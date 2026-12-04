#!/usr/bin/env python3
"""Ling AT-SPI sidecar.

Persistent JSON-lines bridge over stdin/stdout. It deliberately keeps stdout
clean for the protocol and writes diagnostics to stderr.

The sidecar talks to AT-SPI through GObject introspection (gi.repository.Atspi),
so it does not require the separately packaged pyatspi module.
"""
from __future__ import annotations

import json
import math
import os
import random
import re
import shutil
import string
import subprocess
import sys
import time
import traceback

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

SID = "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(6))

INTERACTIVE_ROLES = {
    "button",
    "toggle button",
    "checkbox",
    "radio",
    "textbox",
    "combobox",
    "menuitem",
    "tab",
    "link",
    "slider",
    "spin button",
    "listitem",
    "treeitem",
    "menu",
    "switch",
    "option",
    "search box",
}

CONTEXT_ROLES = {"window", "frame", "dialog", "heading", "status", "alert"}

NOISE_ACTIONS = re.compile(
    r"^(clipboard\.|selection\.|link\.|menu\.popup$|listitem\.scroll-to$|"
    r"text\.|hypertext\.|window\.toggle-maximized$)"
)

DEFAULT_ACTION_ORDER = (
    "click",
    "press",
    "activate",
    "toggle",
    "default.activate",
    "open",
    "select",
    "expand",
)

_ROLE_MAP = {
    "push button": "button",
    "button": "button",
    "toggle button": "toggle button",
    "check box": "checkbox",
    "radio button": "radio",
    "text": "textbox",
    "entry": "textbox",
    "combo box": "combobox",
    "page tab": "tab",
    "list item": "listitem",
    "menu item": "menuitem",
    "check menu item": "menuitem",
    "radio menu item": "menuitem",
    "status bar": "status",
    "frame": "window",
    "application": "application",
    "scroll pane": "scrollpane",
    "viewport": "viewport",
}

REFS: dict[str, dict] = {}
NEXT_REF = 1
CACHE: dict[str, tuple[float, dict]] = {}
APPS_CACHE: tuple[float, list[dict]] | None = None
LAST_ERROR = ""


def log(message: str) -> None:
    print(f"atspi-bridge: {message}", file=sys.stderr, flush=True)


def jsonable(value):
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(v) for v in value]
    return str(value)


def safe_call(node, method: str, default=None):
    try:
        return getattr(node, method)()
    except Exception:
        return default


def app_list() -> list[dict]:
    global APPS_CACHE
    now = time.time()
    if APPS_CACHE and now - APPS_CACHE[0] < 1.0:
        return APPS_CACHE[1]
    desktop = Atspi.get_desktop(0)
    apps: list[dict] = []
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        try:
            apps.append(
                {
                    "name": app.get_name() or "",
                    "pid": app.get_process_id(),
                    "children": app.get_child_count(),
                }
            )
        except Exception:
            continue
    APPS_CACHE = (now, apps)
    return apps


def find_app(pid: int | None = None, name: str | None = None):
    desktop = Atspi.get_desktop(0)
    candidates = []
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        try:
            app_pid = app.get_process_id()
            app_name = app.get_name() or ""
        except Exception:
            continue
        if pid is not None and app_pid == pid:
            candidates.insert(0, app)
            continue
        if name and name.lower() in app_name.lower():
            candidates.append(app)
    return candidates[0] if candidates else None


def wake_frame(frame) -> None:
    """Nudge lazy Chromium/Electron/Firefox accessibility trees.

    Chromium exposes only a skeleton until a client reads attributes on a
    frame. The call is harmless for GTK, but only used when a frame is empty.
    """
    try:
        frame.get_attributes()
    except Exception:
        pass
    try:
        if frame.get_child_count() > 0:
            return
    except Exception:
        return
    for _ in range(10):
        time.sleep(0.05)
        try:
            if frame.get_child_count() > 0:
                return
        except Exception:
            return


def find_app_ready(pid: int | None, name: str | None):
    # Firefox and Chromium can register on AT-SPI lazily, just after the
    # client connects. Retry briefly instead of declaring "no accessibility".
    app = None
    for _ in range(5):
        app = find_app(pid, name)
        if app is not None:
            try:
                if app.get_child_count() == 0:
                    wake_frame(app)
            except Exception:
                pass
            return app
        time.sleep(0.15)
    return app


def role_of(node) -> str:
    raw = (safe_call(node, "get_role_name", "") or "").lower()
    return _ROLE_MAP.get(raw, raw)


def state_names(node) -> list[str]:
    try:
        states = node.get_state_set()
    except Exception:
        return []
    names = []
    for state in (
        "VISIBLE",
        "SHOWING",
        "ENABLED",
        "SENSITIVE",
        "EDITABLE",
        "FOCUSABLE",
        "FOCUSED",
        "CHECKED",
        "SELECTED",
        "EXPANDED",
        "DEFUNCT",
    ):
        try:
            if states.contains(getattr(Atspi.StateType, state)):
                names.append(state.lower())
        except Exception:
            continue
    return names


def is_visible(node) -> bool:
    states = set(state_names(node))
    if "defunct" in states:
        return False
    if "showing" in states or "visible" in states:
        return True
    # Containers and application roots sometimes expose no state set at all;
    # they still need to be traversed to reach their children.
    return not states


def is_editable(node) -> bool:
    try:
        return bool(node.is_editable_text())
    except Exception:
        return False


def is_value(node) -> bool:
    try:
        return bool(node.is_value())
    except Exception:
        return False


def read_text(node, cap: int = 4000) -> str:
    if not node:
        return ""
    try:
        if not node.is_text():
            return ""
    except Exception:
        return ""
    try:
        text_iface = node.get_text_iface()
        count = int(text_iface.get_character_count())
    except Exception:
        return ""
    if count <= 0:
        return ""
    out = []
    total = 0
    offset = 0
    # LINE_END returns the text of the line containing offset. Iterating keeps
    # this compatible with the current GI bindings, whose Accessible.get_text
    # wrapper does not expose the (start, end) pyatspi signature.
    for _ in range(200):
        if offset >= count or total >= cap:
            break
        try:
            segment = text_iface.get_text_at_offset(
                offset, Atspi.TextBoundaryType.LINE_END
            )
        except Exception:
            break
        content = getattr(segment, "content", "") or ""
        end = int(getattr(segment, "end_offset", offset + 1) or offset + 1)
        if content:
            out.append(content)
            total += len(content)
        if end <= offset:
            break
        offset = end
    text = "\n".join(out).rstrip("\n")
    return text[:cap]


def read_value(node):
    role = role_of(node)
    try:
        if role == "checkbox" or role == "radio":
            return state_names(node).count("checked") > 0
    except Exception:
        pass
    # Editable fields must report their text before the combobox fallback.
    # Firefox exposes both the URL bar and YouTube's search input as editable
    # comboboxes; returning the accessible name made every verification fail.
    if is_editable(node) or role == "textbox":
        return read_text(node, cap=1000)
    if role == "combobox":
        name = safe_call(node, "get_name", "") or ""
        if name:
            return name
    if is_value(node):
        try:
            return float(node.get_current_value())
        except Exception:
            pass
    return None


def action_names(node) -> list[str]:
    names = []
    try:
        count = int(node.get_n_actions())
    except Exception:
        return names
    for i in range(count):
        try:
            name = node.get_action_name(i) or ""
        except Exception:
            continue
        if name and not NOISE_ACTIONS.match(name):
            names.append(name)
    return names


def label_for(node) -> str | None:
    # Preferred: AT-SPI relations. GTK4 exposes LABELLED_BY for many widgets,
    # but not all, so fall back to the previous label-like sibling.
    try:
        relations = node.get_relation_set()
        for relation in relations or []:
            try:
                rtype = relation.get_relation_type()
                if rtype in (
                    Atspi.RelationType.LABELLED_BY,
                    Atspi.RelationType.DESCRIBED_BY,
                ):
                    for i in range(relation.get_target_count()):
                        target = relation.get_target(i)
                        name = safe_call(target, "get_name", "") or ""
                        if name:
                            return name
            except Exception:
                continue
    except Exception:
        pass
    # GTK4 DropDown reports its selected value as the accessible name, while
    # the visible label is the immediately preceding sibling. Only use that
    # heuristic for comboboxes; for buttons/sliders it would pick unrelated
    # neighboring labels.
    if role_of(node) != "combobox":
        return None
    try:
        parent = node.get_parent()
        index = int(node.get_index_in_parent())
        if index > 0:
            sibling = parent.get_child_at_index(index - 1)
            if sibling is not None and role_of(sibling) == "label":
                name = safe_call(sibling, "get_name", "") or read_text(sibling, 120)
                if name:
                    return name.strip()[:160]
    except Exception:
        pass
    return None


def node_actions_or_child(node):
    names = action_names(node)
    if names:
        return node, names
    # GTK4 DropDown is a combobox without actions whose child toggle button
    # carries the click action.
    for i in range(min(4, safe_call(node, "get_child_count", 0) or 0)):
        try:
            child = node.get_child_at_index(i)
        except Exception:
            continue
        if child is None:
            continue
        child_names = action_names(child)
        if child_names:
            return child, child_names
    return node, []


def register_ref(node, meta: dict) -> str:
    global NEXT_REF
    ref = f"e{NEXT_REF}"
    NEXT_REF += 1
    meta["ref"] = ref
    meta["created"] = time.time()
    REFS[ref] = {"node": node, "meta": meta}
    return ref


def resolve_ref(ref: str):
    record = REFS.get(ref)
    if not record:
        raise BridgeError("stale_ref", "La referencia no pertenece a esta sesión")
    node = record["node"]
    try:
        states = node.get_state_set()
        if states.contains(Atspi.StateType.DEFUNCT):
            REFS.pop(ref, None)
            raise BridgeError("stale_ref", "El elemento está defunct")
    except BridgeError:
        raise
    except Exception as exc:
        REFS.pop(ref, None)
        raise BridgeError("stale_ref", f"El elemento ya no responde: {exc}") from exc
    return record


class BridgeError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def element_payload(node, meta: dict, include_text: bool = False) -> dict:
    role = role_of(node)
    name = safe_call(node, "get_name", "") or ""
    payload = {
        "ref": meta["ref"],
        "role": role,
        "name": name[:200],
        "states": state_names(node),
    }
    label = label_for(node)
    if label and label != name:
        payload["label"] = label
    value = read_value(node)
    if value not in (None, ""):
        payload["value"] = jsonable(value)
    actions = action_names(node)
    if not actions:
        _, actions = node_actions_or_child(node)
    if actions:
        payload["actions"] = actions
    if include_text and role not in ("textbox", "combobox"):
        text = read_text(node, 1000)
        if text and text != name and text != label:
            payload["text"] = text
    return payload


def find_window(app, title: str | None):
    if not title:
        return None
    needle = title.lower().strip()
    queue = [(app, 0)]
    best = None
    while queue:
        node, depth = queue.pop(0)
        if depth > 4:
            continue
        try:
            role = node.get_role_name()
            name = (node.get_name() or "").strip()
        except Exception:
            role, name = "", ""
        if role in ("frame", "window", "dialog") and name:
            if name.lower() == needle:
                return node
            if needle in name.lower() or name.lower() in needle:
                best = best or node
        try:
            for i in range(node.get_child_count()):
                child = node.get_child_at_index(i)
                if child is not None:
                    queue.append((child, depth + 1))
        except Exception:
            continue
    return best


def find_web_document(root):
    """Return the active web document of a browser window.

    Firefox keeps every tab's document in AT-SPI, including background tabs
    and all the browser chrome (menus, bookmarks, toolbars). Only the selected
    tab has the SHOWING state. Scoping to that document removes thousands of
    irrelevant menu nodes and avoids matches from other tabs.
    """
    if root is None:
        return None
    queue = [(root, 0)]
    documents: list[tuple[object, set[str]]] = []
    while queue:
        node, depth = queue.pop(0)
        if node is None or depth > 10:
            continue
        role = role_of(node)
        if role in ("document web", "document frame", "document"):
            documents.append((node, set(state_names(node))))
        try:
            count = node.get_child_count()
        except Exception:
            continue
        for index in range(count):
            child = node.get_child_at_index(index)
            if child is not None:
                queue.append((child, depth + 1))
    for node, states in reversed(documents):
        if "showing" in states:
            return node
    if documents:
        return documents[-1][0]
    return None


def scope_root(root, scope: str):
    if root is None or scope in ("all", "chrome"):
        return root
    document = find_web_document(root)
    return document if document is not None else root


def traverse_collect(app, window_title: str | None, max_nodes: int, max_depth: int,
                     max_elements: int, include_text: bool,
                     include_context: bool, scope: str = "auto") -> dict:
    root = find_window(app, window_title)
    if root is not None and safe_call(root, "get_child_count", 0) == 0:
        wake_frame(root)
    window_name = safe_call(root, "get_name", "") if root is not None else ""
    root = scope_root(root, scope)
    root_name = safe_call(root, "get_name", "") if root is not None else ""
    visited = 0
    elements: list[dict] = []
    truncated = False
    stack = [(root if root is not None else app, 0)]
    app_name = safe_call(app, "get_name", "") or ""
    app_pid = safe_call(app, "get_process_id", -1)
    window_name = window_name or app_name

    while stack:
        node, depth = stack.pop()
        visited += 1
        if visited > max_nodes:
            truncated = True
            break
        if node is None:
            continue
        visible = is_visible(node)
        role = role_of(node)
        should_add = visible and role in INTERACTIVE_ROLES
        if include_context and visible and role in CONTEXT_ROLES:
            should_add = True
        if should_add:
            meta = {
                "app": app_name,
                "pid": app_pid,
                "window": window_name,
                "role": role,
                "name": safe_call(node, "get_name", "") or "",
            }
            ref = register_ref(node, meta)
            elements.append(element_payload(node, meta, include_text=include_text))
            if len(elements) >= max_elements:
                truncated = True
                break
        if depth >= max_depth:
            continue
        try:
            count = node.get_child_count()
        except Exception:
            continue
        # Reverse order so traversal keeps visual/DOM order.
        for i in range(count - 1, -1, -1):
            try:
                child = node.get_child_at_index(i)
            except Exception:
                continue
            if child is not None:
                stack.append((child, depth + 1))

    return {
        "app": {"name": app_name, "pid": app_pid},
        "window": window_name,
        "elements": elements,
        "truncated": truncated,
        "visited": visited,
    }


def op_apps(_params: dict) -> dict:
    return {"apps": app_list(), "sid": SID}


def op_inspect(params: dict) -> dict:
    pid = params.get("pid")
    app_name = params.get("app")
    window_title = params.get("window")
    max_nodes = int(params.get("max_nodes", 900))
    max_depth = int(params.get("max_depth", 8))
    max_elements = int(params.get("max_elements", 40))
    include_text = bool(params.get("include_text", False))
    include_context = bool(params.get("include_context", True))
    refresh = bool(params.get("refresh", False))
    scope = str(params.get("scope") or "auto")

    key = json.dumps(
        [pid, app_name, window_title, max_nodes, max_depth, max_elements,
         include_text, include_context, scope],
        sort_keys=True,
    )
    now = time.time()
    if not refresh and key in CACHE and now - CACHE[key][0] < 1.0:
        return CACHE[key][1]

    app = find_app_ready(pid if isinstance(pid, int) else None, app_name)
    if app is None:
        raise BridgeError(
            "no_accessibility",
            f"Ninguna aplicación AT-SPI coincide con pid={pid} nombre={app_name}",
        )
    result = traverse_collect(
        app, window_title, max_nodes, max_depth, max_elements, include_text,
        include_context, scope,
    )
    result["sid"] = SID
    CACHE[key] = (now, result)
    return result


def op_find(params: dict) -> dict:
    pid = params.get("pid")
    app_name = params.get("app")
    window_title = params.get("window")
    role_filter = (params.get("role") or "").lower().strip()
    name_filter = (params.get("name") or "").lower().strip()
    text_filter = (params.get("text") or "").lower().strip()
    value_filter = str(params.get("value") or "").lower().strip()
    max_results = int(params.get("max_results", 8))
    max_nodes = int(params.get("max_nodes", 2200))
    max_depth = int(params.get("max_depth", 16))
    scope = str(params.get("scope") or "auto")

    app = find_app_ready(pid if isinstance(pid, int) else None, app_name)
    if app is None:
        raise BridgeError(
            "no_accessibility",
            f"Ninguna aplicación AT-SPI coincide con pid={pid} nombre={app_name}",
        )
    root = find_window(app, window_title)
    if root is not None and safe_call(root, "get_child_count", 0) == 0:
        wake_frame(root)
    window_name = safe_call(root, "get_name", "") if root is not None else ""
    root = scope_root(root, scope)
    window_name = window_name or (safe_call(app, "get_name", "") or "")
    app_name_value = safe_call(app, "get_name", "") or ""
    app_pid = safe_call(app, "get_process_id", -1)
    matches = []
    visited = 0
    stack = [(root if root is not None else app, 0)]
    truncated = False

    while stack:
        node, depth = stack.pop()
        visited += 1
        if visited > max_nodes:
            truncated = True
            break
        if node is None:
            continue
        # Hidden nodes are not candidates, but their descendants can be
        # visible (common in popups and virtualized lists), so traversal below
        # must continue.
        visible = is_visible(node)
        role = role_of(node)
        name = (safe_call(node, "get_name", "") or "")
        label = label_for(node) or ""
        text = ""
        value = ""
        if text_filter:
            text = read_text(node, 1000)
        if value_filter:
            v = read_value(node)
            value = "" if v is None else str(v)
        candidates_role = not role_filter or role == role_filter
        hay_name = f"{name} {label}".lower()
        name_ok = not name_filter or name_filter in hay_name
        text_ok = (
            not text_filter
            or text_filter in text.lower()
            or text_filter in hay_name
        )
        value_ok = not value_filter or value_filter in value.lower()
        query_present = bool(name_filter or text_filter or value_filter or role_filter)
        if not (visible and candidates_role and name_ok and text_ok and value_ok and query_present):
            # Still traverse children.
            if depth < max_depth:
                try:
                    count = node.get_child_count()
                except Exception:
                    count = 0
                for i in range(count - 1, -1, -1):
                    try:
                        child = node.get_child_at_index(i)
                    except Exception:
                        continue
                    if child is not None:
                        stack.append((child, depth + 1))
            continue
        meta = {
            "app": app_name_value,
            "pid": app_pid,
            "window": window_name,
            "role": role,
            "name": name,
        }
        ref = register_ref(node, meta)
        payload = element_payload(node, meta, include_text=bool(text_filter))
        if text_filter and text and "text" not in payload:
            payload["text"] = text[:500]
        score = 0
        if role in INTERACTIVE_ROLES:
            score += 10
        if role == "label":
            score -= 5
        if name_filter:
            if name.strip().lower() == name_filter:
                score += 6
            elif name.strip().lower().startswith(name_filter):
                score += 4
            elif name_filter in name.strip().lower():
                score += 2
            if label.strip().lower() == name_filter:
                score += 3
        payload["_score"] = score
        matches.append(payload)
        if len(matches) >= max_results * 3:
            break
        if depth >= max_depth:
            continue
        try:
            count = node.get_child_count()
        except Exception:
            continue
        for i in range(count - 1, -1, -1):
            try:
                child = node.get_child_at_index(i)
            except Exception:
                continue
            if child is not None:
                stack.append((child, depth + 1))

    matches.sort(key=lambda item: (-int(item.get("_score", 0)), item.get("ref", "")))
    matches = matches[:max_results]
    for item in matches:
        item.pop("_score", None)
    return {
        "app": {"name": app_name_value, "pid": app_pid},
        "window": window_name,
        "matches": matches,
        "visited": visited,
        "truncated": truncated,
        "sid": SID,
    }


def op_state(params: dict) -> dict:
    ref = params.get("ref")
    record = resolve_ref(ref)
    node = record["node"]
    meta = record["meta"]
    payload = element_payload(node, meta, include_text=True)
    payload.update(
        {
            "app": meta.get("app"),
            "pid": meta.get("pid"),
            "window": meta.get("window"),
        }
    )
    return {"element": payload, "sid": SID}


def _find_action(node, requested: str | None):
    target, names = node_actions_or_child(node)
    if not names:
        return None, None, None
    if requested:
        for i, name in enumerate(names):
            if name.lower() == requested.lower():
                return target, i, name
        for i, name in enumerate(names):
            if requested.lower() in name.lower():
                return target, i, name
        return None, None, None
    for wanted in DEFAULT_ACTION_ORDER:
        for i, name in enumerate(names):
            if name.lower() == wanted:
                return target, i, name
    return target, 0, names[0]


def op_act(params: dict) -> dict:
    ref = params.get("ref")
    record = resolve_ref(ref)
    node = record["node"]
    meta = record["meta"]
    target, index, name = _find_action(node, params.get("action"))
    if target is None:
        raise BridgeError(
            "no_action",
            f"El elemento {ref} ({meta.get('role')}) no expone una acción compatible",
        )
    before = state_names(target)
    try:
        ok = bool(target.do_action(index))
    except Exception as exc:
        raise BridgeError("action_failed", f"No se pudo ejecutar {name}: {exc}") from exc
    if not ok:
        raise BridgeError("action_failed", f"La acción {name} devolvió false")
    CACHE.clear()
    time.sleep(0.12)
    return {
        "ok": True,
        "action": name,
        "element": {
            "ref": ref,
            "role": meta.get("role"),
            "name": meta.get("name"),
            "states_before": before,
            "states_after": state_names(target),
        },
        "sid": SID,
    }


def _run_wtype(args: list[str]) -> None:
    if not shutil.which("wtype"):
        raise BridgeError(
            "input_unavailable",
            "wtype no está instalado; se necesita para entrada física de respaldo",
        )
    proc = subprocess.run(
        ["wtype", *args],
        capture_output=True,
        text=True,
        timeout=8,
        env=os.environ.copy(),
    )
    if proc.returncode != 0:
        raise BridgeError(
            "input_failed",
            f"wtype falló ({proc.returncode}): {(proc.stderr or '').strip()[:300]}",
        )


def _run_key_spec(spec: str) -> None:
    """Send one key or a chord such as ctrl+l / alt+Left / ctrl+shift+t."""
    parts = [part.strip() for part in str(spec).split("+") if part.strip()]
    if not parts:
        raise BridgeError("invalid_key", "La tecla está vacía")
    if len(parts) == 1:
        _run_wtype(["-k", parts[0]])
        return
    args: list[str] = []
    for modifier in parts[:-1]:
        args.extend(["-M", modifier])
    args.extend(["-k", parts[-1]])
    for modifier in reversed(parts[:-1]):
        args.extend(["-m", modifier])
    _run_wtype(args)


def _is_focused(node) -> bool:
    try:
        return bool(node.get_state_set().contains(Atspi.StateType.FOCUSED))
    except Exception:
        return False


def focus_node(node, max_tabs: int = 8) -> dict:
    # A combobox may not be focusable itself; its child toggle button is.
    target, actions = node_actions_or_child(node)
    if target is not node:
        node = target
    if _is_focused(node):
        return {"focused": True, "tabs": 0, "method": "already"}
    try:
        result = node.grab_focus()
        if result is not False:
            time.sleep(0.08)
            if _is_focused(node):
                return {"focused": True, "tabs": 0, "method": "grab"}
    except Exception:
        pass
    # Firefox/Chromium text fields often reject grab_focus but expose an
    # "activate"/"click" action that focuses them. Try it before tabbing:
    # 24 tab presses used to cost ~4 s and still failed.
    if role_of(node) in ("textbox", "combobox", "search box"):
        for index, name in enumerate(actions):
            if name.lower() not in ("activate", "click", "press"):
                continue
            try:
                if node.do_action(index):
                    time.sleep(0.08)
                    if _is_focused(node):
                        return {"focused": True, "tabs": 0, "method": "action"}
            except Exception:
                continue
    try:
        if not node.get_state_set().contains(Atspi.StateType.FOCUSABLE):
            raise BridgeError(
                "not_focusable",
                "El elemento no es focusable y grab_focus no está disponible",
            )
    except BridgeError:
        raise
    except Exception:
        pass
    for tab in range(1, max_tabs + 1):
        _run_wtype(["-k", "Tab"])
        time.sleep(0.1)
        if _is_focused(node):
            return {"focused": True, "tabs": tab, "method": "tab"}
    raise BridgeError(
        "focus_failed",
        f"No se pudo enfocar el elemento tras {max_tabs} tabulaciones",
    )


def op_focus(params: dict) -> dict:
    record = resolve_ref(params.get("ref"))
    result = focus_node(record["node"])
    return {**result, "sid": SID}


def op_set_value(params: dict) -> dict:
    record = resolve_ref(params.get("ref"))
    node = record["node"]
    value = params.get("value")
    before = read_value(node)
    if is_editable(node) or role_of(node) == "textbox":
        try:
            ok = bool(node.set_text_contents(str(value)))
        except Exception as exc:
            raise BridgeError("set_value_failed", f"No se pudo escribir: {exc}") from exc
        if not ok:
            raise BridgeError("set_value_failed", "set_text_contents devolvió false")
    elif is_value(node):
        try:
            ok = bool(node.set_current_value(float(value)))
        except Exception as exc:
            raise BridgeError("set_value_failed", f"No se pudo fijar el valor: {exc}") from exc
        if not ok:
            raise BridgeError("set_value_failed", "set_current_value devolvió false")
    else:
        raise BridgeError(
            "unsupported",
            f"El elemento {role_of(node)} no expone texto editable ni Value",
        )
    time.sleep(0.08)
    after = read_value(node)
    CACHE.clear()
    return {
        "ok": True,
        "before": jsonable(before),
        "after": jsonable(after),
        "verified": str(after) == str(value) if after is not None else None,
        "sid": SID,
    }


def op_press(params: dict) -> dict:
    ref = params.get("ref")
    keys = params.get("keys") or []
    if isinstance(keys, str):
        keys = [keys]
    focus = None
    if ref:
        record = resolve_ref(ref)
        focus = focus_node(record["node"])
    for key in keys:
        _run_key_spec(str(key))
        time.sleep(0.06)
    CACHE.clear()
    return {"ok": True, "keys": keys, "focus": focus, "sid": SID}


def op_type(params: dict) -> dict:
    record = resolve_ref(params.get("ref"))
    node = record["node"]
    text = str(params.get("text", ""))
    replace = bool(params.get("replace", True))
    focus = focus_node(node)
    before = read_value(node)
    used = "set_text_contents"
    ok = False
    if replace and (is_editable(node) or role_of(node) == "textbox"):
        try:
            ok = bool(node.set_text_contents(text))
        except Exception:
            ok = False
    if not ok:
        used = "wtype"
        if replace:
            # Ctrl+A then type. wtype -M/-m hold and release a modifier.
            _run_wtype(["-M", "ctrl", "-k", "a", "-m", "ctrl"])
            time.sleep(0.05)
        _run_wtype(["--", text])
        ok = True
    time.sleep(0.1)
    after = read_value(node)
    CACHE.clear()
    return {
        "ok": True,
        "method": used,
        "focus": focus,
        "before": jsonable(before),
        "after": jsonable(after),
        "verified": str(after) == text if after is not None else None,
        "sid": SID,
    }


def op_select(params: dict) -> dict:
    record = resolve_ref(params.get("ref"))
    node = record["node"]
    role = role_of(node)
    option = params.get("option")
    option_index = params.get("option_index")
    # A previous failed selection can leave the popup open; Escape returns
    # focus to the combobox before we try to focus/tab to it.
    try:
        _run_wtype(["-k", "Escape"])
        time.sleep(0.12)
    except BridgeError:
        pass
    focus = focus_node(node)
    before = read_value(node)
    # Open the popup: prefer the semantic action of the combobox/child toggle,
    # then fall back to Return.
    opened = False
    try:
        target, index, _ = _find_action(node, None)
        if target is not None:
            opened = bool(target.do_action(index))
    except Exception:
        opened = False
    if not opened:
        _run_wtype(["-k", "Return"])
    time.sleep(0.25)

    # Prefer the real option element. GTK4 popup list items have no names but
    # their child labels do, so matching only get_name() misses them.
    app = find_app(record["meta"].get("pid"))
    option_node = None
    if app is not None and isinstance(option, str) and option:
        option_node = _find_option_node(app, option, max_nodes=2200)
    if option_node is not None:
        try:
            target, idx, _ = _find_action(option_node, None)
            if target is not None and bool(target.do_action(idx)):
                time.sleep(0.2)
                after = read_value(node)
                CACHE.clear()
                return {
                    "ok": True,
                    "method": "option_action",
                    "before": jsonable(before),
                    "after": jsonable(after),
                    "verified": str(after).lower() == option.lower(),
                    "focus": focus,
                    "sid": SID,
                }
        except Exception:
            pass
        try:
            index = int(option_node.get_index_in_parent())
            _run_wtype(["-k", "Home"])
            for _ in range(max(0, index)):
                _run_wtype(["-k", "Down"])
                time.sleep(0.04)
            _run_wtype(["-k", "Return"])
            time.sleep(0.2)
            after = read_value(node)
            CACHE.clear()
            return {
                "ok": True,
                "method": "option_index",
                "before": jsonable(before),
                "after": jsonable(after),
                "verified": str(after).strip().lower() == option.strip().lower(),
                "focus": focus,
                "sid": SID,
            }
        except Exception:
            pass

    # Keyboard fallback: walk the list and stop when the combobox reports the
    # requested value. This works with GTK4 DropDown, whose popup list items
    # do not expose names.
    if option_index is not None:
        steps = int(option_index)
        _run_wtype(["-k", "Home"])
        for _ in range(max(0, steps)):
            _run_wtype(["-k", "Down"])
            time.sleep(0.05)
        _run_wtype(["-k", "Return"])
        time.sleep(0.15)
        after = read_value(node)
        CACHE.clear()
        return {
            "ok": True,
            "method": "keyboard_index",
            "before": jsonable(before),
            "after": jsonable(after),
            "verified": None,
            "focus": focus,
            "sid": SID,
        }

    if isinstance(option, str) and option:
        for _ in range(30):
            _run_wtype(["-k", "Down"])
            time.sleep(0.06)
            current = read_value(node)
            if current is not None and str(current).strip().lower() == option.strip().lower():
                _run_wtype(["-k", "Return"])
                time.sleep(0.15)
                after = read_value(node)
                CACHE.clear()
                return {
                    "ok": True,
                    "method": "keyboard_search",
                    "before": jsonable(before),
                    "after": jsonable(after),
                    "verified": str(after).strip().lower() == option.strip().lower(),
                    "focus": focus,
                    "sid": SID,
                }
        _run_wtype(["-k", "Escape"])
        raise BridgeError(
            "option_not_found",
            f"No se encontró la opción {option!r}; valor actual {read_value(node)!r}",
        )
    _run_wtype(["-k", "Return"])
    after = read_value(node)
    CACHE.clear()
    return {
        "ok": True,
        "method": "keyboard",
        "before": jsonable(before),
        "after": jsonable(after),
        "verified": None,
        "focus": focus,
        "sid": SID,
    }


def _find_option_node(root, needle: str, max_nodes: int):
    needle_lower = needle.strip().lower()
    stack = [(root, 0)]
    visited = 0
    while stack:
        node, depth = stack.pop()
        visited += 1
        if visited > max_nodes:
            break
        if node is None or not is_visible(node):
            continue
        try:
            name = (node.get_name() or "").strip()
            role = role_of(node)
        except Exception:
            name, role = "", ""
        if role in ("listitem", "menuitem", "option"):
            if name and needle_lower in name.lower():
                return node
            # GTK4 list items expose their label as a descendant.
            try:
                for i in range(node.get_child_count()):
                    child = node.get_child_at_index(i)
                    child_name = (safe_call(child, "get_name", "") or "").strip()
                    if child_name and needle_lower in child_name.lower():
                        return node
                    try:
                        for j in range(child.get_child_count()):
                            grand = child.get_child_at_index(j)
                            grand_name = (safe_call(grand, "get_name", "") or "").strip()
                            if grand_name and needle_lower in grand_name.lower():
                                return node
                    except Exception:
                        continue
            except Exception:
                pass
        if depth >= 12:
            continue
        try:
            for i in range(node.get_child_count() - 1, -1, -1):
                child = node.get_child_at_index(i)
                if child is not None:
                    stack.append((child, depth + 1))
        except Exception:
            continue
    return None


def op_scroll(params: dict) -> dict:
    ref = params.get("ref")
    direction = (params.get("direction") or "down").lower()
    amount = max(1, min(20, int(params.get("amount", 1))))
    key = {
        "down": "Page_Down",
        "up": "Page_Up",
        "left": "Left",
        "right": "Right",
        "home": "Home",
        "end": "End",
    }.get(direction, "Page_Down")
    focus = None
    if ref:
        record = resolve_ref(ref)
        focus = focus_node(record["node"])
    for _ in range(amount):
        _run_wtype(["-k", key])
        time.sleep(0.05)
    CACHE.clear()
    return {"ok": True, "direction": direction, "amount": amount, "focus": focus, "sid": SID}


def _find_url_bar(root):
    if root is None:
        return None
    queue = [(root, 0)]
    while queue:
        node, depth = queue.pop(0)
        if node is None or depth > 8:
            continue
        try:
            attrs = node.get_attributes() or {}
        except Exception:
            attrs = {}
        if attrs.get("id") in ("urlbar-input", "omnibox"):
            return node
        role = role_of(node)
        name = (safe_call(node, "get_name", "") or "").lower()
        haystack = f"{name} {attrs.get('class', '')}".lower()
        if role in ("combobox", "textbox") and any(
            hint in haystack
            for hint in (
                "address",
                "dirección",
                "search with google",
                "buscar con google",
                "omnibox",
            )
        ):
            return node
        try:
            count = node.get_child_count()
        except Exception:
            continue
        for index in range(count):
            child = node.get_child_at_index(index)
            if child is not None:
                queue.append((child, depth + 1))
    return None


def _clipboard_types() -> list[str]:
    try:
        proc = subprocess.run(
            ["wl-paste", "--list-types"],
            capture_output=True,
            text=True,
            timeout=2,
            env=os.environ.copy(),
        )
        if proc.returncode != 0:
            return []
        return [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    except Exception:
        return []


def _clipboard_text() -> str:
    try:
        proc = subprocess.run(
            ["wl-paste", "-n"],
            capture_output=True,
            text=True,
            timeout=2,
            env=os.environ.copy(),
        )
        return proc.stdout if proc.returncode == 0 else ""
    except Exception:
        return ""


def _clipboard_write(text: str) -> None:
    try:
        subprocess.run(
            ["wl-copy"],
            input=text,
            text=True,
            timeout=2,
            env=os.environ.copy(),
        )
    except Exception:
        pass


def _valid_url(value: str) -> str | None:
    candidate = value.strip()
    if not candidate:
        return None
    if candidate.startswith(("http://", "https://")):
        return candidate
    return None


def op_navigate(params: dict) -> dict:
    url = _valid_url(str(params.get("url", "")))
    if url is None:
        raise BridgeError("invalid_url", "La URL debe empezar por http:// o https://")
    if params.get("new_tab"):
        _run_key_spec("ctrl+t")
        time.sleep(0.25)
    types = _clipboard_types()
    previous = None
    # Only preserve plain-text clipboards; rich or image content cannot be
    # restored faithfully.
    if types and all(item.startswith("text/") for item in types):
        previous = _clipboard_text()
    method = "wtype"
    # Pasting is faster than typing and avoids Chrome omnibox autocomplete
    # eating characters such as "/?" when the domain is in history.
    if shutil.which("wl-copy") and shutil.which("wl-paste"):
        _clipboard_write(url)
        _run_key_spec("ctrl+l")
        time.sleep(0.15)
        _run_key_spec("ctrl+v")
        time.sleep(0.2)
        _run_key_spec("Return")
        method = "clipboard"
        time.sleep(0.35)
        if previous is not None:
            _clipboard_write(previous)
    else:
        _run_key_spec("ctrl+l")
        time.sleep(0.15)
        _run_wtype(["--", url])
        time.sleep(0.1)
        _run_key_spec("Return")
    CACHE.clear()
    return {
        "ok": True,
        "url": url,
        "new_tab": bool(params.get("new_tab")),
        "method": method,
        "sid": SID,
    }


def op_url(params: dict) -> dict:
    pid = params.get("pid")
    app_name = params.get("app")
    window_title = params.get("window")
    app = find_app_ready(pid if isinstance(pid, int) else None, app_name)
    if app is None:
        raise BridgeError(
            "no_accessibility",
            f"Ninguna aplicación AT-SPI coincide con pid={pid} nombre={app_name}",
        )
    root = find_window(app, window_title)
    bar = _find_url_bar(root)
    direct = _valid_url(read_text(bar, 2000).strip()) if bar is not None else None
    if direct:
        return {"url": direct, "method": "atspi", "sid": SID}

    types = _clipboard_types()
    previous = None
    # Only preserve plain-text clipboards; rich or image content cannot be
    # restored faithfully, so it is better to leave the new URL in place.
    if types and all(item.startswith("text/") for item in types):
        previous = _clipboard_text()
    _run_key_spec("ctrl+l")
    time.sleep(0.15)
    _run_key_spec("ctrl+c")
    time.sleep(0.25)
    copied = _clipboard_text().strip()
    _run_key_spec("Escape")
    url = _valid_url(copied)
    if previous is not None:
        _clipboard_write(previous)
    if url is None:
        raise BridgeError(
            "url_unavailable",
            "No se pudo leer una URL completa de la barra de direcciones",
        )
    return {"url": url, "method": "clipboard", "sid": SID}


def op_ping(_params: dict) -> dict:
    return {
        "ok": True,
        "sid": SID,
        "python": sys.version.split()[0],
        "atspi": "gi.repository.Atspi",
        "apps": len(app_list()),
        "wtype": shutil.which("wtype"),
    }


def dispatch(op: str, params: dict) -> dict:
    handlers = {
        "apps": op_apps,
        "inspect": op_inspect,
        "find": op_find,
        "state": op_state,
        "act": op_act,
        "focus": op_focus,
        "set_value": op_set_value,
        "press": op_press,
        "type": op_type,
        "select": op_select,
        "scroll": op_scroll,
        "navigate": op_navigate,
        "url": op_url,
        "ping": op_ping,
    }
    handler = handlers.get(op)
    if handler is None:
        raise BridgeError("unknown_op", f"Operación desconocida: {op}")
    return handler(params)


def main() -> None:
    # A first call makes D-Bus failures visible early and warms up GI.
    try:
        app_list()
    except Exception as exc:
        log(f"AT-SPI no disponible al arrancar: {exc}")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except Exception as exc:
            print(json.dumps({"id": None, "ok": False, "error": {"code": "bad_json", "message": str(exc)}}), flush=True)
            continue
        request_id = request.get("id")
        op = request.get("op", "")
        if op == "shutdown":
            print(json.dumps({"id": request_id, "ok": True, "result": {"bye": True}}), flush=True)
            return
        try:
            result = dispatch(op, request.get("params") or {})
            print(json.dumps({"id": request_id, "ok": True, "result": jsonable(result)}), flush=True)
        except BridgeError as exc:
            print(
                json.dumps(
                    {"id": request_id, "ok": False, "error": {"code": exc.code, "message": exc.message}}
                ),
                flush=True,
            )
        except Exception as exc:
            global LAST_ERROR
            LAST_ERROR = f"{type(exc).__name__}: {exc}"
            log(traceback.format_exc())
            print(
                json.dumps(
                    {"id": request_id, "ok": False, "error": {"code": "internal", "message": LAST_ERROR}}
                ),
                flush=True,
            )


if __name__ == "__main__":
    main()
