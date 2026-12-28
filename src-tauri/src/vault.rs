//! Secret storage in the Windows Credential Manager (Generic credential, per user).
//! The AI Hub API token lives here and nowhere else: it is never written to the app
//! database, a config file, or the log, and the UI can only ask whether one is saved.

pub const AIHUB_TARGET: &str = "GenieXStudio/aihub-api-token";

/// Rejects values that cannot be a token before they are stored or put in an argv.
pub fn validate_token(t: &str) -> Result<String, String> {
    let t = t.trim();
    if t.len() < 8 || t.len() > 512 {
        return Err("The token looks too short or too long. Copy it from AI Hub: Account, Settings, API Token.".into());
    }
    if t.chars().any(|c| c.is_whitespace() || c.is_control()) || t.starts_with('-') {
        return Err("The token must be a single word without spaces.".into());
    }
    Ok(t.to_string())
}

/// `…abcd`: enough for the user to recognise which token is saved, not enough to use it.
pub fn hint(token: &str) -> String {
    let n = token.chars().count();
    if n <= 8 {
        return "saved".to_string();
    }
    let tail: String = token.chars().skip(n - 4).collect();
    format!("…{tail}")
}

#[cfg(windows)]
mod imp {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_FLAGS, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn write(target: &str, secret: &str) -> Result<(), String> {
        let mut target_w = wide(target);
        let mut user_w = wide("GenieX Studio");
        let mut blob: Vec<u8> = secret.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let cred = CREDENTIALW {
            Flags: CRED_FLAGS(0),
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target_w.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: PWSTR(user_w.as_mut_ptr()),
            ..Default::default()
        };
        let r = unsafe { CredWriteW(&cred, 0) };
        // Do not leave the plaintext copy lingering in this process longer than needed.
        blob.iter_mut().for_each(|b| *b = 0);
        r.map_err(|e| format!("Windows Credential Manager refused the write: {e}"))
    }

    pub fn read(target: &str) -> Result<Option<String>, String> {
        let target_w = wide(target);
        let mut out: *mut CREDENTIALW = std::ptr::null_mut();
        unsafe {
            match CredReadW(PCWSTR(target_w.as_ptr()), CRED_TYPE_GENERIC, 0, &mut out) {
                Ok(()) => {}
                Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => return Ok(None),
                Err(e) => return Err(format!("Windows Credential Manager read failed: {e}")),
            }
            let c = &*out;
            let bytes = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize);
            let units: Vec<u16> = bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
            CredFree(out as *const _);
            Ok(Some(String::from_utf16_lossy(&units)))
        }
    }

    pub fn delete(target: &str) -> Result<bool, String> {
        let target_w = wide(target);
        match unsafe { CredDeleteW(PCWSTR(target_w.as_ptr()), CRED_TYPE_GENERIC, 0) } {
            Ok(()) => Ok(true),
            Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => Ok(false),
            Err(e) => Err(format!("Windows Credential Manager delete failed: {e}")),
        }
    }
}

#[cfg(not(windows))]
mod imp {
    const NA: &str = "Secure token storage needs the Windows Credential Manager.";
    pub fn write(_: &str, _: &str) -> Result<(), String> {
        Err(NA.into())
    }
    pub fn read(_: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub fn delete(_: &str) -> Result<bool, String> {
        Ok(false)
    }
}

pub fn save_token(token: &str) -> Result<String, String> {
    let t = validate_token(token)?;
    imp::write(AIHUB_TARGET, &t)?;
    Ok(hint(&t))
}

pub fn load_token() -> Result<Option<String>, String> {
    imp::read(AIHUB_TARGET)
}

pub fn clear_token() -> Result<bool, String> {
    imp::delete(AIHUB_TARGET)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_validated_and_hinted_without_leaking() {
        assert!(validate_token("").is_err());
        assert!(validate_token("short").is_err());
        assert!(validate_token("has space inside").is_err());
        assert!(validate_token("--flag-like-token").is_err());
        assert!(validate_token(&"x".repeat(600)).is_err());
        assert_eq!(validate_token("  abcdEFGH1234  ").unwrap(), "abcdEFGH1234");
        assert_eq!(hint("abcdEFGH1234"), "…1234");
        assert_eq!(hint("tiny"), "saved");
        assert!(!hint("abcdEFGH1234").contains("abcdEFGH"));
    }

    /// Talks to the real Credential Manager, using a throwaway target that is removed again.
    #[cfg(windows)]
    #[test]
    fn credential_manager_roundtrip_overwrite_and_delete() {
        let target = format!("GenieXStudio/test-{:08x}", rand::random::<u32>());
        assert_eq!(imp::read(&target).unwrap(), None);
        imp::write(&target, "first-Secret-ü-value").unwrap();
        assert_eq!(imp::read(&target).unwrap().as_deref(), Some("first-Secret-ü-value"));
        imp::write(&target, "second-value-12345").unwrap();
        assert_eq!(imp::read(&target).unwrap().as_deref(), Some("second-value-12345"));
        assert!(imp::delete(&target).unwrap());
        assert_eq!(imp::read(&target).unwrap(), None);
        assert!(!imp::delete(&target).unwrap(), "deleting a missing credential is not an error");
    }
}
