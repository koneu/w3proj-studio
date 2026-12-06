//! Windows security helpers for the MCP pipe and the game-folder check: the user a process runs as (its SID, as a
//! string such as `S-1-5-21-…`), the user behind a pipe's server end, and a security descriptor from SDDL. Kept small;
//! the decisions built on these answers are plain functions elsewhere, tested on every system.

use std::os::windows::io::RawHandle;

use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, PSID, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};

/// The flag for `OpenOptionsExt::security_qos_flags`: the pipe's server may learn who the client is, but can't act
/// as the client (impersonate it).
pub const SECURITY_IDENTIFICATION: u32 = windows_sys::Win32::Storage::FileSystem::SECURITY_IDENTIFICATION;

/// A SID as its string form; None when it can't be converted.
///
/// # Safety
/// `sid` must point at a valid SID.
pub unsafe fn sid_string(sid: PSID) -> Option<String> {
    let mut out: *mut u16 = std::ptr::null_mut();
    // SAFETY: `sid` is valid (the caller's promise); `out` gets a LocalAlloc'd NUL-terminated string, freed below.
    if unsafe { ConvertSidToStringSidW(sid, &mut out) } == 0 || out.is_null() {
        return None;
    }
    let mut len = 0;
    // SAFETY: `out` is NUL-terminated.
    while unsafe { *out.add(len) } != 0 {
        len += 1;
    }
    // SAFETY: `len` u16s were just read from `out`.
    let s = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(out, len) });
    // SAFETY: `out` came from LocalAlloc in ConvertSidToStringSidW.
    unsafe { LocalFree(out.cast()) };
    Some(s)
}

/// The SID of the user a process (by its handle) runs as.
fn process_user(process: HANDLE) -> Option<String> {
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: `process` is a process handle with query rights; `token` is closed below.
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }
    // TOKEN_USER and the SID after it; u64s keep the buffer aligned for the struct's pointer.
    let mut buf = [0u64; 64];
    let mut len = 0u32;
    // SAFETY: the buffer's size is given in bytes; `token` is open.
    let ok = unsafe { GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), std::mem::size_of_val(&buf) as u32, &mut len) };
    let sid = if ok != 0 {
        // SAFETY: GetTokenInformation wrote a TOKEN_USER at the buffer's start, its SID inside the buffer.
        unsafe { sid_string((*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid) }
    } else {
        None
    };
    // SAFETY: opened above.
    unsafe { CloseHandle(token) };
    sid
}

/// The SID of the user this process runs as.
pub fn own_sid() -> Option<String> {
    // SAFETY: the pseudo handle of this process needs no closing.
    process_user(unsafe { GetCurrentProcess() })
}

/// The SID of the user the process at the server end of a connected pipe runs as.
pub fn pipe_server_sid(pipe: RawHandle) -> Option<String> {
    let mut pid = 0u32;
    // SAFETY: `pipe` is the client end of a named pipe, open while this runs.
    if unsafe { GetNamedPipeServerProcessId(pipe as HANDLE, &mut pid) } == 0 {
        return None;
    }
    // SAFETY: plain call; the handle is closed below.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let sid = process_user(process);
    // SAFETY: opened above.
    unsafe { CloseHandle(process) };
    sid
}

/// A security descriptor made from SDDL text, freed when dropped.
pub struct Descriptor(PSECURITY_DESCRIPTOR);

impl Descriptor {
    pub fn from_sddl(sddl: &str) -> std::io::Result<Self> {
        let wide: Vec<u16> = sddl.encode_utf16().chain(std::iter::once(0)).collect();
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        // SAFETY: `wide` is NUL-terminated; `sd` gets a LocalAlloc'd descriptor, freed in Drop.
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(wide.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Self(sd))
    }

    pub fn as_ptr(&self) -> PSECURITY_DESCRIPTOR {
        self.0
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: from LocalAlloc in ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe { LocalFree(self.0) };
    }
}
