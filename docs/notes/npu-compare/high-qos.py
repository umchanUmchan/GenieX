"""Asks Windows to give a running process full speed (HighQoS), also on battery.
python high-qos.py <pid of geniex.exe>   Undone when that process ends."""
import ctypes
import sys
from ctypes import wintypes


class State(ctypes.Structure):
    _fields_ = [("Version", wintypes.ULONG), ("ControlMask", wintypes.ULONG), ("StateMask", wintypes.ULONG)]


PROCESS_SET_INFORMATION, POWER_THROTTLING, EXECUTION_SPEED = 0x0200, 4, 1
k = ctypes.WinDLL("kernel32", use_last_error=True)
k.OpenProcess.restype = wintypes.HANDLE
k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
k.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
k.CloseHandle.argtypes = [wintypes.HANDLE]
h = k.OpenProcess(PROCESS_SET_INFORMATION, False, int(sys.argv[1]))
if not h:
    raise ctypes.WinError(ctypes.get_last_error())
s = State(1, EXECUTION_SPEED, 0)
if not k.SetProcessInformation(h, POWER_THROTTLING, ctypes.byref(s), ctypes.sizeof(s)):
    raise ctypes.WinError(ctypes.get_last_error())
k.CloseHandle(h)
print("HighQoS set")
