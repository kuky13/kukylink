//! Finds phones on the local network. Windows does the asking, so no firewall prompt appears.

use std::{
    ffi::c_void,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::mpsc::{Receiver, Sender, channel},
    time::{Duration, Instant},
};

use windows::{
    Win32::{Foundation::DNS_REQUEST_PENDING, NetworkManagement::Dns::*},
    core::{HSTRING, PCWSTR, PWSTR},
};

pub const CONNECT: &str = "_adb-tls-connect._tcp.local";
pub const PAIRING: &str = "_adb-tls-pairing._tcp.local";

pub struct Found {
    /// What comes before the service name, such as `adb-XXXX-yyyy`.
    pub name: String,
    pub addr: SocketAddr,
}

type Names = Sender<String>;
type Answers = Sender<Option<Found>>;

unsafe extern "system" fn browsed(_: u32, context: *const c_void, records: *const DNS_RECORDW) {
    unsafe {
        let names = &*context.cast::<Names>();
        let mut r = records;
        while let Some(record) = r.as_ref() {
            // With no time to live it says goodbye.
            if record.wType == DNS_TYPE_PTR.0 && record.dwTtl > 0 {
                let _ = names.send(record.Data.PTR.pNameHost.to_string().unwrap_or_default());
            }
            r = record.pNext;
        }
        if !records.is_null() {
            DnsFree(Some(records.cast()), DnsFreeRecordList);
        }
    }
}

unsafe extern "system" fn resolved(_: u32, context: *const c_void, instance: *const DNS_SERVICE_INSTANCE) {
    unsafe {
        let answers = &*context.cast::<Answers>();
        let found = instance.as_ref().and_then(|i| {
            let ip = i.ip4Address.as_ref()?;
            let full = i.pszInstanceName.to_string().ok()?;
            Some(Found {
                name: full.split("._adb").next()?.to_string(),
                addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::from(ip.to_ne_bytes())), i.wPort),
            })
        });
        let _ = answers.send(found);
        if !instance.is_null() {
            DnsServiceFreeInstance(instance);
        }
    }
}

/// Looks until dropped.
pub struct Browser {
    names: Receiver<String>,
    cancel: Box<DNS_SERVICE_CANCEL>,
    /// Windows may still call back for a moment, so the sender is never freed.
    _context: *const Names,
}

impl Browser {
    pub fn new(service: &str) -> Option<Self> {
        let (tx, names) = channel();
        let context = Box::into_raw(Box::new(tx)) as *const Names;
        let query = HSTRING::from(service);
        let request = DNS_SERVICE_BROWSE_REQUEST {
            Version: DNS_QUERY_REQUEST_VERSION1.0,
            InterfaceIndex: 0,
            QueryName: PCWSTR(query.as_ptr()),
            Anonymous: DNS_SERVICE_BROWSE_REQUEST_0 {
                pBrowseCallback: Some(browsed),
            },
            pQueryContext: context as *mut c_void,
        };
        let mut cancel = Box::new(DNS_SERVICE_CANCEL::default());
        let status = unsafe { DnsServiceBrowse(&request, &mut *cancel) };
        (status == DNS_REQUEST_PENDING).then_some(Self {
            names,
            cancel,
            _context: context,
        })
    }

    /// Next announcement that can be turned into an address, or `None` after `wait`.
    pub fn next(&self, wait: Duration) -> Option<Found> {
        let end = Instant::now() + wait;
        loop {
            let name = self
                .names
                .recv_timeout(end.saturating_duration_since(Instant::now()))
                .ok()?;
            if let Some(found) = resolve(&name) {
                return Some(found);
            }
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        unsafe { DnsServiceBrowseCancel(&*self.cancel) };
    }
}

fn resolve(instance: &str) -> Option<Found> {
    let (tx, rx) = channel();
    let context = Box::into_raw(Box::new(tx)) as *const Answers;
    let mut name: Vec<u16> = instance.encode_utf16().chain([0]).collect();
    let request = DNS_SERVICE_RESOLVE_REQUEST {
        Version: DNS_QUERY_REQUEST_VERSION1.0,
        InterfaceIndex: 0,
        QueryName: PWSTR(name.as_mut_ptr()),
        pResolveCompletionCallback: Some(resolved),
        pQueryContext: context as *mut c_void,
    };
    let mut cancel = DNS_SERVICE_CANCEL::default();
    unsafe {
        if DnsServiceResolve(&request, &mut cancel) != DNS_REQUEST_PENDING {
            return None;
        }
        let answer = rx.recv_timeout(Duration::from_secs(4));
        if answer.is_err() {
            DnsServiceResolveCancel(&cancel);
        }
        answer.ok().flatten()
    }
}
