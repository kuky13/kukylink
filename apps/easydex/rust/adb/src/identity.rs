use std::sync::Arc;

use ring::{
    rsa::PublicKeyComponents,
    signature::{KeyPair, RsaKeyPair},
};
use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
    sign::CertifiedKey,
};

use crate::{
    error::{Error, Result},
    pubkey,
};

/// Label sent along with the key. Deliberately says nothing about the user.
pub const KEY_LABEL: &str = "easydex";

/// The RSA-2048 key that identifies this app to adbd, plus its TLS certificate.
#[derive(Clone)]
pub struct Identity {
    pub(crate) certified: Arc<CertifiedKey>,
    public_text: String,
}

impl Identity {
    /// Loads an unencrypted PKCS#8 RSA-2048 key.
    pub fn from_pkcs8(pkcs8: &[u8]) -> Result<Self> {
        Self::labelled(pkcs8, KEY_LABEL)
    }

    /// The same with another name in the phone's list of paired devices.
    pub fn labelled(pkcs8: &[u8], label: &str) -> Result<Self> {
        let key = |e: &dyn std::fmt::Display| Error::Key(e.to_string());
        let rsa = RsaKeyPair::from_pkcs8(pkcs8).map_err(|e| key(&e))?;
        let public = PublicKeyComponents::<Vec<u8>>::from(rsa.public_key());
        let exponent = public.e.iter().fold(0u32, |a, b| a << 8 | *b as u32);
        let public_text = pubkey::to_text(&pubkey::encode(&public.n, exponent)?, label);

        let der = PrivatePkcs8KeyDer::from(pkcs8.to_vec());
        let signer =
            rcgen::KeyPair::from_pkcs8_der_and_sign_algo(&der, &rcgen::PKCS_RSA_SHA256).map_err(|e| key(&e))?;
        let mut params = rcgen::CertificateParams::default();
        params.distinguished_name = rcgen::DistinguishedName::new();
        params.distinguished_name.push(rcgen::DnType::CommonName, "adb");
        params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        params.key_usages = vec![
            rcgen::KeyUsagePurpose::DigitalSignature,
            rcgen::KeyUsagePurpose::KeyCertSign,
        ];
        params.not_before = rcgen::date_time_ymd(2020, 1, 1);
        params.not_after = rcgen::date_time_ymd(2049, 12, 31);
        let cert: CertificateDer<'static> = params.self_signed(&signer).map_err(|e| key(&e))?.into();

        let signing = rustls::crypto::ring::sign::any_supported_type(&PrivateKeyDer::Pkcs8(der))?;
        Ok(Self {
            certified: Arc::new(CertifiedKey::new(vec![cert], signing)),
            public_text,
        })
    }

    /// Public key in the form adbd stores.
    pub fn public_text(&self) -> &str {
        &self.public_text
    }
}
