import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Services.UPower
import QtQuick
import QtQuick.Effects
import QtQuick.Layouts
import qs.CustomTheme

// Shows the active system power profile as an icon (leaf / gauge / rocket) and
// opens a small popup menu to switch between power-saver, balanced and
// performance. Reads and writes through Quickshell's PowerProfiles service,
// which is backed by power-profiles-daemon; no shell-out is needed. The module
// is always visible (unlike the battery module) so the profile can be changed
// both on battery and while plugged in.
Rectangle {
    id: profileRoot

    // power-profiles-daemon is ordered after multi-user.target, which can be
    // delayed at boot (e.g. by a network wait-online timeout). Quickshell's
    // PowerProfiles service initialises only once, on first access, and if the
    // daemon is not up yet it gives up for the rest of the session. Wait for
    // systemd to report the daemon active before touching PowerProfiles.
    property bool daemonReady: false

    Process {
        id: daemonCheck
        command: ["systemctl", "is-active", "--quiet", "power-profiles-daemon"]
        running: true
        onExited: (code) => {
            if (code === 0)
                profileRoot.daemonReady = true
            else
                daemonRetry.start()
        }
    }

    Timer {
        id: daemonRetry
        interval: 2000
        repeat: false
        onTriggered: daemonCheck.running = true
    }

    // Current profile as reported by power-profiles-daemon. Guarded so the
    // first access to PowerProfiles happens only when the daemon is up.
    readonly property int current: daemonReady ? PowerProfiles.profile : PowerProfile.Balanced
    // Whether the daemon offers a performance profile (some machines don't).
    readonly property bool hasPerformance: daemonReady && PowerProfiles.hasPerformanceProfile

    // Whether the switch popup is open.
    property bool menuOpen: false
    // Set by the keyboard navigation in StatusbarWindow.
    property bool focused: false

    // The three selectable profiles, in ascending-power order. Performance is
    // dropped when the daemon does not expose it.
    readonly property var profiles: {
        let list = [
            { "value": PowerProfile.PowerSaver,  "label": "Power Saver",  "icon": "../shared/icons/profile-power-saver.svg" },
            { "value": PowerProfile.Balanced,    "label": "Balanced",     "icon": "../shared/icons/profile-balanced.svg" }
        ]
        if (hasPerformance)
            list.push({ "value": PowerProfile.Performance, "label": "Performance", "icon": "../shared/icons/profile-performance.svg" })
        return list
    }

    // Icon for the currently active profile, shown in the bar.
    readonly property string iconSource: {
        switch (current) {
        case PowerProfile.PowerSaver:   return "../shared/icons/profile-power-saver.svg"
        case PowerProfile.Performance:  return "../shared/icons/profile-performance.svg"
        default:                        return "../shared/icons/profile-balanced.svg"
        }
    }

    // Apply a profile and close the menu. Writing before the daemon is up
    // would initialise PowerProfiles too early and break it for the session.
    function setProfile(value: int): void {
        if (!profileRoot.daemonReady)
            return
        PowerProfiles.profile = value
        profileRoot.menuOpen = false
    }

    // Mouse click / keyboard Return: toggle the switch popup.
    function activate(): void {
        profileRoot.menuOpen = !profileRoot.menuOpen
    }

    readonly property bool active: mouseArea.containsMouse || profileRoot.focused || profileRoot.menuOpen

    implicitWidth: 30
    implicitHeight: 30
    radius: 15

    // Same accent-filled circle as BarButton on hover/selection/open.
    color: active ? Theme.primary : "transparent"
    Behavior on color {
        ColorAnimation { duration: 500; easing.type: Easing.OutQuint }
    }

    Image {
        anchors.centerIn: parent
        source: profileRoot.iconSource
        width: 18
        height: 18
        sourceSize.width: 18
        sourceSize.height: 18
        fillMode: Image.PreserveAspectFit
        layer.enabled: true
        layer.effect: MultiEffect {
            colorization: 1.0
            colorizationColor: profileRoot.active ? Theme.background : Theme.primary
            Behavior on colorizationColor {
                ColorAnimation { duration: 500; easing.type: Easing.OutQuint }
            }
        }
    }

    MouseArea {
        id: mouseArea
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: profileRoot.activate()
    }

    // ==========================================
    // SWITCH POPUP
    // ==========================================
    // Anchored just below the icon. grabFocus lets a click outside dismiss it.
    PopupWindow {
        id: popup
        anchor.item: profileRoot
        anchor.edges: Edges.Bottom
        anchor.gravity: Edges.Bottom
        anchor.margins.top: 10
        // Center the popup under the icon.
        anchor.rect.x: profileRoot.width / 2 - popup.width / 2

        visible: profileRoot.menuOpen

        // Grab input while open so a click anywhere outside the popup dismisses
        // it — the same primitive the status bar itself uses.
        HyprlandFocusGrab {
            windows: [popup]
            active: profileRoot.menuOpen
            onCleared: profileRoot.menuOpen = false
        }

        implicitWidth: 220
        implicitHeight: profileRoot.daemonReady ? menuColumn.implicitHeight + 16 : 52
        color: "transparent"

        // Take keyboard focus while open so Escape closes the menu (the popup
        // is opened via keyboard Return as well as by mouse). forceActiveFocus
        // on show because the popup surface is only created once visible.
        FocusScope {
            id: keyScope
            anchors.fill: parent
            focus: true
            Keys.onEscapePressed: profileRoot.menuOpen = false
        }

        onVisibleChanged: {
            if (visible)
                keyScope.forceActiveFocus()
        }

        // Card background, matching the sidebar's context menus: flat
        // background with a thin accent border.
        Rectangle {
            anchors.fill: parent
            radius: 8
            color: Theme.background
            border.color: Theme.primary
            border.width: 1
        }

        Text {
            anchors.centerIn: parent
            visible: !profileRoot.daemonReady
            text: "Iniciando servicio de energía…"
            color: Theme.primary
            font.family: Theme.fontFamily
            font.pixelSize: 13
        }

        ColumnLayout {
            id: menuColumn
            anchors.fill: parent
            anchors.margins: 8
            spacing: 2
            visible: profileRoot.daemonReady

            Repeater {
                model: profileRoot.profiles
                delegate: Rectangle {
                    required property var modelData
                    readonly property bool selected: modelData.value === profileRoot.current
                    Layout.fillWidth: true
                    implicitHeight: 36
                    radius: 4
                    color: rowMouse.containsMouse || selected ? Theme.primary : "transparent"
                    Behavior on color {
                        ColorAnimation { duration: 200; easing.type: Easing.OutQuint }
                    }

                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 10
                        anchors.rightMargin: 10
                        spacing: 8

                        Image {
                            Layout.alignment: Qt.AlignVCenter
                            source: modelData.icon
                            width: 16
                            height: 16
                            sourceSize.width: 16
                            sourceSize.height: 16
                            fillMode: Image.PreserveAspectFit
                            layer.enabled: true
                            layer.effect: MultiEffect {
                                colorization: 1.0
                                colorizationColor: (rowMouse.containsMouse || selected) ? Theme.background : Theme.primary
                            }
                        }

                        Text {
                            Layout.alignment: Qt.AlignVCenter
                            Layout.fillWidth: true
                            text: modelData.label
                            color: (rowMouse.containsMouse || selected) ? Theme.background : Theme.primary
                            font.family: Theme.fontFamily
                            font.pixelSize: 14
                            font.bold: selected
                        }
                    }

                    MouseArea {
                        id: rowMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: profileRoot.setProfile(modelData.value)
                    }
                }
            }
        }
    }
}
