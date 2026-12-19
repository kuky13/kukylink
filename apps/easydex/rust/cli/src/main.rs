//! Developer tool: exercises the ADB layer from a computer. Not shipped in the APK.
//!
//! The key is an unencrypted PKCS#8 DER file, for test keys only:
//! `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -outform DER -out key.der`

use std::{net::TcpListener, time::Duration};

use easydex_adb::{Connection, Identity, pairing, service};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let key = |path: &str| -> Result<Identity, Box<dyn std::error::Error>> {
        Ok(Identity::from_pkcs8(&std::fs::read(path)?)?)
    };
    match args[..] {
        ["pair", file, addr, code] => {
            println!(
                "paired, device guid has {} chars",
                pairing::pair(addr.parse()?, code, &key(file)?)?.len()
            );
        }
        ["shell", file, addr, command] => {
            let conn = Connection::open(addr.parse()?, &key(file)?)?;
            let out = service::shell(&conn, command, Duration::from_secs(30))?;
            print!("{}", out.stdout);
            eprint!("{}", out.stderr);
            std::process::exit(out.status as i32);
        }
        // Pretends to be a phone, so the official `adb pair` can test our crypto.
        ["serve-pairing", file, port, code] => {
            let listener = TcpListener::bind(("127.0.0.1", port.parse()?))?;
            let id = key(file)?;
            println!("waiting on {}", listener.local_addr()?);
            let (sock, _) = listener.accept()?;
            let key = pairing::serve_once(sock, code, &id, "adb-easydex-test")?;
            println!("peer key: {key}");
        }
        _ => eprintln!("usage: pair KEY ADDR CODE | shell KEY ADDR CMD | serve-pairing KEY PORT CODE"),
    }
    Ok(())
}
