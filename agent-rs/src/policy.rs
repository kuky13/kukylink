//! What the AI may never touch. Kept identical to `SECRET` in client-node/kukylink.mjs and src/mcp.mjs
//! (test `same_rules_as_node` reads the JavaScript list and fails if they drift apart).
use regex::RegexSet;
use std::sync::OnceLock;

pub const SECRET_PATTERNS: &[&str] = &[
    r"(^|/)\.env(\.[^/]*)?$",
    r"(^|/)\.(ssh|gnupg|aws|azure|kube|docker)(/|$)",
    r"(^|/)\.config/(gcloud|gh)(/|$)",
    r"(^|/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$",
    r"\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn|asc|gpg)$",
    r"(^|/)\.(npmrc|pypirc|netrc|git-credentials|pgpass)$",
    r"(^|/)credentials(\.[a-z]+)?$",
    r"(^|/)(secrets?|tokens?)\.(json|ya?ml|toml|txt)$",
    r"(^|/)(Login Data|Cookies|Web Data|key[34]\.db|logins\.json)$",
    r"(^|/)\.kukylink(/|$)",
    r"(^|/)\.drippy(/|$)",
];

/// Folders never walked by searches (big, generated, or the Kukylink trash itself).
pub const SKIP_DIRS: &[&str] = &[".git", "node_modules", "__pycache__", ".venv", "venv", TRASH, ".drippy-lixeira", ".next", "dist", "build"];
pub const TRASH: &str = ".kukylink-lixeira";

fn set() -> &'static RegexSet {
    static S: OnceLock<RegexSet> = OnceLock::new();
    S.get_or_init(|| RegexSet::new(SECRET_PATTERNS.iter().map(|p| format!("(?i){p}"))).expect("secret patterns"))
}

/// `rel` uses forward slashes: relative to the shared folder, or absolute in admin mode.
pub fn is_secret(rel: &str) -> bool {
    set().is_match(rel)
}

pub fn skip_dir(name: &str) -> bool {
    SKIP_DIRS.contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blocks_credentials() {
        for p in [".env", "a/.env.local", ".ssh/id_rsa", "x/.aws/credentials", "k.PEM", "secrets.json", ".kukylink/config.json",
            "Chrome/Default/Login Data", "C:/Users/a/.ssh", "/home/a/.config/gh/hosts.yml", "chaves/id_ed25519"] {
            assert!(is_secret(p), "{p} deveria ser bloqueado");
        }
        for p in ["nota.txt", "env.txt", "src/main.rs", "keys.md", "tokenizer.json", ".envrc2/x"] {
            assert!(!is_secret(p), "{p} não deveria ser bloqueado");
        }
    }
    /// The three copies of the list (agent Node, server, this file) must stay the same.
    #[test]
    fn same_rules_as_node() {
        let js = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../client-node/kukylink.mjs")).unwrap();
        let start = js.find("const SECRET = [").unwrap();
        let block = &js[start..start + js[start..].find("];").unwrap()];
        let found: Vec<String> = regex::Regex::new(r"/((?:[^/\\\n]|\\.|\[[^\]]*\])+)/i").unwrap()
            .captures_iter(block).map(|c| c[1].replace(r"\/", "/")).collect();
        let ours: Vec<String> = SECRET_PATTERNS.iter().map(|s| s.to_string()).collect();
        assert_eq!(found, ours);
    }
}
