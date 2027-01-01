// A small Python program that limits itself, then starts the command. Python
// gives access to the functions of the system without anything to compile.

// Landlock: part of Linux, for any user. Everything not listed is refused.
export const LINUX_LAUNCHER = String.raw`
import ctypes, json, os, sys
options = json.loads(sys.argv[1])
libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long

def call(number, *args):
    result = libc.syscall(ctypes.c_long(number), *args)
    if result < 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
    return result

WRITE, READ, TRUNCATE = 1 << 1, 1 << 2, 1 << 14
CHANGE = WRITE | TRUNCATE | sum(1 << bit for bit in range(4, 14))

class Rule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed", ctypes.c_uint64), ("parent", ctypes.c_int32)]

def allow(ruleset, path, rights):
    try:
        fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    except OSError:
        return
    try:
        if not os.path.isdir(path):
            rights &= WRITE | READ | TRUNCATE
        rule = Rule(rights, fd)
        call(445, ctypes.c_int(ruleset), ctypes.c_int(1), ctypes.byref(rule), ctypes.c_uint(0))
    finally:
        os.close(fd)

def within(path, parent):
    return path == parent or path.startswith(parent.rstrip("/") + "/")

def allow_reading(ruleset, path, hidden):
    real = os.path.realpath(path)
    if any(within(real, item) for item in hidden):
        return
    if not any(within(item, real) for item in hidden):
        return allow(ruleset, path, READ)
    if real != path:
        return
    try:
        names = os.listdir(path)
    except OSError:
        return
    for name in names:
        allow_reading(ruleset, os.path.join(path, name), hidden)

# Landlock only knows what is allowed: every port but the one of this app.
def allow_other_ports(ruleset, closed):
    rule = (ctypes.c_uint64 * 2)(2, 0)
    add, args = libc.syscall, (ctypes.c_long(445), ctypes.c_int(ruleset), ctypes.c_int(2), ctypes.byref(rule), ctypes.c_uint(0))
    for port in range(65536):
        if port != closed:
            rule[1] = port
            if add(*args) < 0:
                raise OSError("network rules")

try:
    version = call(444, None, ctypes.c_size_t(0), ctypes.c_uint(1))
    if version < 3:
        raise OSError("this Linux is too old")
    limits_network = version >= 4
    handled = (ctypes.c_uint64 * 2)(CHANGE | READ, 2 if limits_network else 0)
    ruleset = call(444, ctypes.byref(handled), ctypes.c_size_t(16 if limits_network else 8), ctypes.c_uint(0))
    if limits_network:
        allow_other_ports(ruleset, options["port"])
    allow_reading(ruleset, "/", options["hidden"])
    for path in options["writable"] + ["/tmp", "/var/tmp", "/dev/shm", "/dev/pts"]:
        allow(ruleset, path, CHANGE | READ)
    for name in ("null", "zero", "full", "random", "urandom", "tty", "ptmx"):
        allow(ruleset, "/dev/" + name, WRITE | READ | TRUNCATE)
    if libc.prctl(38, 1, 0, 0, 0) != 0:
        raise OSError("no_new_privs")
    call(446, ctypes.c_int(ruleset), ctypes.c_uint(0))
    os.close(ruleset)
except Exception as error:
    print("The protection of commands could not start: %s" % error, file=sys.stderr)
    sys.exit(97)
# Would reach programs of the desktop, which are not limited.
os.environ.pop("DBUS_SESSION_BUS_ADDRESS", None)
command = options["command"]
os.execvp(command[0], command)
`;
