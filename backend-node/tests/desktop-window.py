# The window that desktop-control.test.ts drives: a field, a button and a label
# that shows what reached them. GTK on Linux, Cocoa on macOS.
import sys

TITLE = "Ruche (test) window"

if sys.platform == "darwin":
    import objc
    from AppKit import (
        NSApplication, NSBackingStoreBuffered, NSButton, NSMakeRect, NSMenu, NSMenuItem, NSObject, NSTextField, NSWindow,
    )

    class Actions(NSObject):
        def save_(self, sender):
            label.setStringValue_("saved " + field.stringValue())

        def shortcut_(self, sender):
            label.setStringValue_("shortcut received")

        def windowWillClose_(self, note):
            app.terminate_(None)

    app = NSApplication.sharedApplication()
    app.setActivationPolicy_(0)
    actions = Actions.alloc().init()
    bar, item, menu = NSMenu.alloc().init(), NSMenuItem.alloc().init(), NSMenu.alloc().initWithTitle_("File")
    entry = menu.addItemWithTitle_action_keyEquivalent_("Shortcut", "shortcut:", "a")
    entry.setTarget_(actions)
    item.setSubmenu_(menu)
    bar.addItem_(item)
    app.setMainMenu_(bar)
    window = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(NSMakeRect(200, 200, 400, 200), 3, NSBackingStoreBuffered, False)
    window.setTitle_(TITLE)
    window.setReleasedWhenClosed_(False)
    window.setDelegate_(actions)
    field = NSTextField.alloc().initWithFrame_(NSMakeRect(20, 140, 300, 24))
    field.setAccessibilityIdentifier_("name-field")
    button = NSButton.buttonWithTitle_target_action_("Save", actions, "save:")
    button.setFrame_(NSMakeRect(20, 80, 100, 32))
    label = NSTextField.labelWithString_("nothing yet")
    label.setFrame_(NSMakeRect(20, 30, 360, 24))
    for view in (field, button, label):
        window.contentView().addSubview_(view)
    window.makeKeyAndOrderFront_(None)
    app.activateIgnoringOtherApps_(True)
    app.run()
else:
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gdk, Gtk

    window = Gtk.Window(title=TITLE)
    window.set_default_size(400, 200)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
    field, button, label = Gtk.Entry(), Gtk.Button(label="Save"), Gtk.Label(label="nothing yet")
    button.connect("clicked", lambda _: label.set_text("saved " + field.get_text()))

    def on_key(_, event):
        if event.keyval == Gdk.KEY_a and event.state & Gdk.ModifierType.CONTROL_MASK:
            label.set_text("shortcut received")
            return True

    window.connect("key-press-event", on_key)
    window.connect("destroy", Gtk.main_quit)
    for widget in (field, button, label):
        box.add(widget)
    window.add(box)
    window.show_all()
    Gtk.main()
