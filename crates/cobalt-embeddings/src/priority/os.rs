//! Lowers the calling thread's CPU priority and, where the OS allows it, raises it back later.
//!
//! [`Thread::lower_current`] returns a handle only when the thread was lowered and can be raised
//! again: never for a thread that already ran at background priority or lower.

#[cfg(all(test, target_os = "linux"))]
pub(crate) use imp::BACKGROUND_NICE;
pub(crate) use imp::Thread;

#[cfg(target_os = "linux")]
mod imp {
    use std::ffi::{c_int, c_uint};

    /// Nice value for background threads.
    pub(crate) const BACKGROUND_NICE: c_int = 5;

    /// Linux does not let an unprivileged process lower a nice value again, so a lowered thread
    /// cannot be raised back. Nice values are proportional shares there: a lowered thread is
    /// slowed down by busier threads but never stopped.
    pub(crate) enum Thread {}

    impl Thread {
        pub(crate) fn lower_current() -> Option<Self> {
            unsafe extern "C" {
                fn getpriority(which: c_int, who: c_uint) -> c_int;
                fn setpriority(which: c_int, who: c_uint, priority: c_int) -> c_int;
            }
            const PRIO_PROCESS: c_int = 0;
            // SAFETY: both calls take plain integers. On Linux the nice value is per thread and
            // PRIO_PROCESS with who = 0 names the calling thread only. A failed read returns -1,
            // which only leads to the same harmless attempt to set the background value.
            unsafe {
                if getpriority(PRIO_PROCESS, 0) < BACKGROUND_NICE {
                    setpriority(PRIO_PROCESS, 0, BACKGROUND_NICE);
                }
            }
            None
        }

        pub(crate) fn raise(&mut self) {
            match *self {}
        }

        pub(crate) fn lower(&mut self) {
            match *self {}
        }

        #[cfg(test)]
        pub(crate) fn is_raised(&self) -> bool {
            match *self {}
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::ffi::{c_int, c_void};

    type Handle = *mut c_void;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> Handle;
        fn GetCurrentThread() -> Handle;
        fn GetThreadPriority(thread: Handle) -> c_int;
        fn SetThreadPriority(thread: Handle, priority: c_int) -> c_int;
        fn DuplicateHandle(
            source_process: Handle,
            source: Handle,
            target_process: Handle,
            target: *mut Handle,
            desired_access: u32,
            inherit: c_int,
            options: u32,
        ) -> c_int;
        fn CloseHandle(handle: Handle) -> c_int;
    }

    const THREAD_PRIORITY_BELOW_NORMAL: c_int = -1;
    const THREAD_PRIORITY_ERROR_RETURN: c_int = 0x7FFF_FFFF;
    const DUPLICATE_SAME_ACCESS: u32 = 2;

    /// An owned handle to a lowered thread, and the priority it had before.
    pub(crate) struct Thread {
        handle: Handle,
        original: c_int,
    }

    // SAFETY: a thread handle refers to a kernel object of this process; any thread may use or
    // close it.
    unsafe impl Send for Thread {}

    impl Thread {
        pub(crate) fn lower_current() -> Option<Self> {
            // SAFETY: GetCurrentProcess and GetCurrentThread return pseudo handles that need no
            // closing. DuplicateHandle turns the thread's pseudo handle into a real one, which the
            // returned value owns and closes on drop. The other calls only read or change the
            // priority of the calling thread.
            unsafe {
                let current = GetCurrentThread();
                let original = GetThreadPriority(current);
                if original == THREAD_PRIORITY_ERROR_RETURN
                    || original <= THREAD_PRIORITY_BELOW_NORMAL
                {
                    return None;
                }
                let process = GetCurrentProcess();
                let mut handle = std::ptr::null_mut();
                // Without a real handle the thread could not be raised again: leave it as it is.
                if DuplicateHandle(
                    process,
                    current,
                    process,
                    &mut handle,
                    0,
                    0,
                    DUPLICATE_SAME_ACCESS,
                ) == 0
                {
                    return None;
                }
                let thread = Self { handle, original };
                (SetThreadPriority(current, THREAD_PRIORITY_BELOW_NORMAL) != 0).then_some(thread)
            }
        }

        pub(crate) fn raise(&mut self) {
            // SAFETY: `handle` is a valid thread handle owned by this value.
            unsafe { SetThreadPriority(self.handle, self.original) };
        }

        pub(crate) fn lower(&mut self) {
            // SAFETY: `handle` is a valid thread handle owned by this value.
            unsafe { SetThreadPriority(self.handle, THREAD_PRIORITY_BELOW_NORMAL) };
        }

        #[cfg(test)]
        pub(crate) fn is_raised(&self) -> bool {
            // SAFETY: `handle` is a valid thread handle owned by this value.
            unsafe { GetThreadPriority(self.handle) == self.original }
        }
    }

    impl Drop for Thread {
        fn drop(&mut self) {
            // SAFETY: this value owns the handle and closes it exactly once.
            unsafe { CloseHandle(self.handle) };
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::{c_int, c_uint, c_void};

    unsafe extern "C" {
        fn pthread_self() -> *mut c_void;
        fn qos_class_self() -> c_uint;
        fn pthread_set_qos_class_self_np(qos_class: c_uint, relative_priority: c_int) -> c_int;
        fn pthread_override_qos_class_start_np(
            thread: *mut c_void,
            qos_class: c_uint,
            relative_priority: c_int,
        ) -> *mut c_void;
        fn pthread_override_qos_class_end_np(qos_override: *mut c_void) -> c_int;
    }

    // Values of qos_class_t from <sys/qos.h>.
    const QOS_CLASS_UNSPECIFIED: c_uint = 0;
    const QOS_CLASS_UTILITY: c_uint = 0x11;
    const QOS_CLASS_DEFAULT: c_uint = 0x15;

    /// A lowered thread, the class it had before, and the override that raises it back while one
    /// is active (null otherwise).
    pub(crate) struct Thread {
        thread: *mut c_void,
        original: c_uint,
        raised: *mut c_void,
    }

    // SAFETY: a pthread_t names a thread of this process from any thread, and the thread is
    // only used while it is alive: its registration, which ends any override, is dropped before
    // the thread exits. An override may be ended from any thread.
    unsafe impl Send for Thread {}

    impl Thread {
        pub(crate) fn lower_current() -> Option<Self> {
            // SAFETY: these calls only read or change the quality-of-service class of the calling
            // thread, which this module never configures with explicit scheduling parameters.
            unsafe {
                let current = qos_class_self();
                if current != QOS_CLASS_UNSPECIFIED && current <= QOS_CLASS_UTILITY {
                    return None;
                }
                if pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0) != 0 {
                    return None;
                }
                let original = if current == QOS_CLASS_UNSPECIFIED {
                    QOS_CLASS_DEFAULT
                } else {
                    current
                };
                Some(Self {
                    thread: pthread_self(),
                    original,
                    raised: std::ptr::null_mut(),
                })
            }
        }

        pub(crate) fn raise(&mut self) {
            if self.raised.is_null() {
                // SAFETY: the thread is alive while this value exists; `lower` or drop ends the
                // override.
                self.raised =
                    unsafe { pthread_override_qos_class_start_np(self.thread, self.original, 0) };
            }
        }

        pub(crate) fn lower(&mut self) {
            if !self.raised.is_null() {
                // SAFETY: `raised` came from pthread_override_qos_class_start_np and is ended once.
                unsafe { pthread_override_qos_class_end_np(self.raised) };
                self.raised = std::ptr::null_mut();
            }
        }

        #[cfg(test)]
        pub(crate) fn is_raised(&self) -> bool {
            !self.raised.is_null()
        }
    }

    impl Drop for Thread {
        fn drop(&mut self) {
            self.lower();
        }
    }
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
mod imp {
    /// Threads keep their priority on other systems.
    pub(crate) enum Thread {}

    impl Thread {
        pub(crate) fn lower_current() -> Option<Self> {
            None
        }

        pub(crate) fn raise(&mut self) {
            match *self {}
        }

        pub(crate) fn lower(&mut self) {
            match *self {}
        }

        #[cfg(test)]
        pub(crate) fn is_raised(&self) -> bool {
            match *self {}
        }
    }
}
