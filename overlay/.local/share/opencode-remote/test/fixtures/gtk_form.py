#!/usr/bin/env python3
"""Aplicación GTK4 controlada para probar AT-SPI sin datos reales.

Se usa solo en tests. Expone etiquetas, un entry, un DropDown, un checkbox,
un botón, un slider y una etiqueta de estado.
"""
import gi

gi.require_version("Gtk", "4.0")
from gi.repository import Gtk


class Form(Gtk.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title="Ling A11y Test")
        self.set_default_size(460, 380)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        box.set_margin_top(16)
        box.set_margin_bottom(16)
        box.set_margin_start(16)
        box.set_margin_end(16)
        self.set_child(box)

        box.append(Gtk.Label(label="Nombre", xalign=0))
        self.name = Gtk.Entry()
        self.name.set_placeholder_text("Escribe tu nombre")
        self.name.update_property([Gtk.AccessibleProperty.LABEL], ["Nombre"])
        box.append(self.name)

        box.append(Gtk.Label(label="Pais", xalign=0))
        self.country = Gtk.DropDown.new_from_strings(["Spain", "Mexico", "Argentina"])
        self.country.update_property([Gtk.AccessibleProperty.LABEL], ["Pais"])
        box.append(self.country)

        self.check = Gtk.CheckButton(label="Acepto los terminos")
        box.append(self.check)

        self.button = Gtk.Button(label="Continuar")
        self.button.connect("clicked", self.on_click)
        box.append(self.button)

        self.result = Gtk.Label(label="Sin enviar")
        box.append(self.result)

        self.scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 100, 1)
        self.scale.set_value(25)
        self.scale.update_property([Gtk.AccessibleProperty.LABEL], ["Volumen"])
        box.append(self.scale)

        self.counter = 0

    def on_click(self, _button):
        self.counter += 1
        name = self.name.get_text() or "(vacio)"
        item = self.country.get_selected_item()
        country = item.get_string() if item else "?"
        self.result.set_text(f"OK {name} {country} {self.counter}")
        print(f"SUBMIT {self.counter} {name} {country}", flush=True)


def main():
    app = Gtk.Application(application_id="dev.sayago.lingtest")

    def activate(application):
        window = Form(application)
        application.win = window
        window.present()

    app.connect("activate", activate)
    app.run([])


if __name__ == "__main__":
    main()
