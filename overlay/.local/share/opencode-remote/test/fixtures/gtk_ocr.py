#!/usr/bin/env python3
"""Ventana GTK4 de alto contraste para probar OCR/fallback visual."""
import gi

gi.require_version("Gtk", "4.0")
from gi.repository import Gtk


class OcrWindow(Gtk.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title="Ling OCR Test")
        self.set_default_size(620, 260)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        box.set_margin_top(24)
        box.set_margin_bottom(24)
        box.set_margin_start(24)
        box.set_margin_end(24)
        self.set_child(box)
        label = Gtk.Label(label="LING OCR 123")
        label.set_markup('<span font="52" weight="bold">LING OCR 123</span>')
        box.append(label)
        second = Gtk.Label(label="fallback visual")
        second.set_markup('<span font="24">fallback visual</span>')
        box.append(second)


def main():
    app = Gtk.Application(application_id="dev.sayago.lingocr")

    def activate(application):
        window = OcrWindow(application)
        application.win = window
        window.present()

    app.connect("activate", activate)
    app.run([])


if __name__ == "__main__":
    main()
