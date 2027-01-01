// Small Python programs that limit themselves, then start the command. Python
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

try:
    if call(444, None, ctypes.c_size_t(0), ctypes.c_uint(1)) < 3:
        raise OSError("this Linux is too old")
    handled = ctypes.c_uint64(CHANGE | READ)
    ruleset = call(444, ctypes.byref(handled), ctypes.c_size_t(8), ctypes.c_uint(0))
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

// A "write restricted" token: to change something, the identity created for a
// folder must be allowed there too, and it is only allowed in that folder.
export const WINDOWS_LAUNCHER = String.raw`
import ctypes, hashlib, json, os, struct, subprocess, sys
from ctypes import wintypes as w
options = json.loads(sys.argv[1])
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
security = ctypes.WinDLL("advapi32", use_last_error=True)
P = ctypes.c_void_p

def declare(library, name, result, *args):
    function = getattr(library, name)
    function.restype, function.argtypes = result, args
    return function

class Sid(ctypes.Structure):
    _fields_ = [("sid", P), ("attributes", w.DWORD)]

class Access(ctypes.Structure):
    _fields_ = [("rights", w.DWORD), ("mode", ctypes.c_int), ("inheritance", w.DWORD),
                ("multiple", P), ("operation", ctypes.c_int), ("form", ctypes.c_int), ("type", ctypes.c_int), ("sid", P)]

class Startup(ctypes.Structure):
    _fields_ = [("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR), ("title", w.LPWSTR)] + [
        (name, w.DWORD) for name in ("x", "y", "xs", "ys", "xc", "yc", "fill", "flags")] + [
        ("show", w.WORD), ("size2", w.WORD), ("data2", P), ("stdin", P), ("stdout", P), ("stderr", P)]

class Process(ctypes.Structure):
    _fields_ = [("process", P), ("thread", P), ("pid", w.DWORD), ("tid", w.DWORD)]

to_sid = declare(security, "ConvertStringSidToSidW", w.BOOL, w.LPCWSTR, ctypes.POINTER(P))
same_sid = declare(security, "EqualSid", w.BOOL, P, P)
get_ace = declare(security, "GetAce", w.BOOL, P, w.DWORD, ctypes.POINTER(P))
get_security = declare(security, "GetNamedSecurityInfoW", w.DWORD, w.LPCWSTR, ctypes.c_int, w.DWORD, P, P, ctypes.POINTER(P), P, ctypes.POINTER(P))
set_security = declare(security, "SetNamedSecurityInfoW", w.DWORD, w.LPCWSTR, ctypes.c_int, w.DWORD, P, P, P, P)
set_entries = declare(security, "SetEntriesInAclW", w.DWORD, w.ULONG, P, P, ctypes.POINTER(P))
open_token = declare(security, "OpenProcessToken", w.BOOL, P, w.DWORD, ctypes.POINTER(P))
read_token = declare(security, "GetTokenInformation", w.BOOL, P, ctypes.c_int, P, w.DWORD, ctypes.POINTER(w.DWORD))
write_token = declare(security, "SetTokenInformation", w.BOOL, P, ctypes.c_int, P, w.DWORD)
restrict = declare(security, "CreateRestrictedToken", w.BOOL, P, w.DWORD, w.DWORD, P, w.DWORD, P, w.DWORD, P, ctypes.POINTER(P))
start = declare(security, "CreateProcessAsUserW", w.BOOL, P, w.LPCWSTR, w.LPWSTR, P, P, w.BOOL, w.DWORD, P, w.LPCWSTR, P, P)
current_process = declare(kernel, "GetCurrentProcess", P)
std_handle = declare(kernel, "GetStdHandle", P, w.DWORD)
handle_flags = declare(kernel, "SetHandleInformation", w.BOOL, P, w.DWORD, w.DWORD)
create_job = declare(kernel, "CreateJobObjectW", P, P, w.LPCWSTR)
set_job = declare(kernel, "SetInformationJobObject", w.BOOL, P, ctypes.c_int, P, w.DWORD)
join_job = declare(kernel, "AssignProcessToJobObject", w.BOOL, P, P)
resume = declare(kernel, "ResumeThread", w.DWORD, P)
wait = declare(kernel, "WaitForSingleObject", w.DWORD, P, w.DWORD)
exit_code = declare(kernel, "GetExitCodeProcess", w.BOOL, P, ctypes.POINTER(w.DWORD))

def check(ok):
    if not ok:
        raise ctypes.WinError(ctypes.get_last_error())

def sid_of(text):
    sid = P()
    check(to_sid(text, ctypes.byref(sid)))
    return sid

def token_data(token, kind):
    size = w.DWORD()
    read_token(token, kind, None, 0, ctypes.byref(size))
    data = ctypes.create_string_buffer(size.value)
    check(read_token(token, kind, data, size, ctypes.byref(size)))
    return data

def with_access(acl, sids, rights, inheritance):
    entries = (Access * len(sids))(*[Access(rights, 1, inheritance, None, 0, 0, 0, sid) for sid in sids])
    result = P()
    problem = set_entries(len(sids), entries, acl, ctypes.byref(result))
    if problem:
        raise ctypes.WinError(problem)
    return result

def open_folder(folder):
    digest = hashlib.sha256(os.path.normcase(folder).encode("utf-8", "surrogatepass")).digest()
    sid = sid_of("S-1-5-21-%d-%d-%d-%d" % struct.unpack("<4I", digest[:16]))
    acl, descriptor = P(), P()
    if get_security(folder, 1, 4, None, None, ctypes.byref(acl), None, ctypes.byref(descriptor)) or not acl:
        return sid
    for index in range(struct.unpack("<H", ctypes.string_at(acl.value + 4, 2))[0]):
        ace = P()
        if get_ace(acl, index, ctypes.byref(ace)) and ctypes.string_at(ace, 1) == b"\0" and same_sid(P(ace.value + 8), sid):
            return sid
    # Done once per folder. The rights of the person do not change.
    set_security(folder, 1, 4, None, None, with_access(acl, [sid], 0x1301FF, 3), None)
    return sid

try:
    folders = [open_folder(folder) for folder in options["writable"]]
    token = P()
    check(open_token(current_process(), 0xF01FF, ctypes.byref(token)))
    groups = token_data(token, 2)
    count = struct.unpack_from("<I", groups)[0]
    session = [item.sid for item in (Sid * count).from_buffer(groups, 8) if item.attributes & 0xC0000000 == 0xC0000000]
    allowed = folders + [P(sid) for sid in session]
    limits = (Sid * (len(allowed) + 1))(*[Sid(sid, 0) for sid in allowed + [sid_of("S-1-1-0")]])
    limited = P()
    check(restrict(token, 1 | 4 | 8, 0, None, 0, None, len(limits), limits, ctypes.byref(limited)))
    # What the command creates in memory (pipes, events) must be usable by it.
    usual = P.from_buffer(token_data(limited, 6))
    default = with_access(usual, allowed, 0x10000000, 0)
    check(write_token(limited, 6, ctypes.byref(default), ctypes.sizeof(default)))

    startup = Startup(cb=ctypes.sizeof(Startup), flags=0x100, desktop="winsta0\\default")
    for name, number in (("stdin", -10), ("stdout", -11), ("stderr", -12)):
        handle = std_handle(number & 0xFFFFFFFF)
        if handle:
            handle_flags(handle, 1, 1)
        setattr(startup, name, handle)
    job = create_job(None, None)
    check(job)
    limit = ctypes.create_string_buffer(144)
    struct.pack_into("<I", limit, 16, 0x2000)
    check(set_job(job, 9, limit, 144))
    line = ctypes.create_unicode_buffer(subprocess.list2cmdline(options["command"]))
    process = Process()
    check(start(limited, None, line, None, None, True, 0x4 | 0x400 | 0x08000000, None, None, ctypes.byref(startup), ctypes.byref(process)))
    join_job(job, process.process)
    resume(process.thread)
except Exception as error:
    print("The protection of commands could not start: %s" % error, file=sys.stderr)
    sys.stderr.flush()
    os._exit(97)
wait(process.process, 0xFFFFFFFF)
code = w.DWORD()
exit_code(process.process, ctypes.byref(code))
# Stopped early, everything stops. At the end, a server left running goes on.
struct.pack_into("<I", limit, 16, 0)
set_job(job, 9, limit, 144)
os._exit(ctypes.c_int(code.value).value)
`;
