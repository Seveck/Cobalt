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

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThread() -> *mut c_void;
        fn GetThreadPriority(thread: *mut c_void) -> c_int;
        fn SetThreadPriority(thread: *mut c_void, priority: c_int) -> c_int;
    }

    const THREAD_PRIORITY_BELOW_NORMAL: c_int = -1;

    /// Lowered threads are not raised again.
    pub(crate) enum Thread {}

    impl Thread {
        pub(crate) fn lower_current() -> Option<Self> {
            // SAFETY: GetCurrentThread returns a pseudo handle for the calling thread that needs
            // no closing; the other calls only read or change that thread's priority. A failed
            // read returns a large sentinel, which only leads to a harmless attempt to lower it.
            unsafe {
                let thread = GetCurrentThread();
                if GetThreadPriority(thread) > THREAD_PRIORITY_BELOW_NORMAL {
                    SetThreadPriority(thread, THREAD_PRIORITY_BELOW_NORMAL);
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

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::{c_int, c_uint};

    unsafe extern "C" {
        fn qos_class_self() -> c_uint;
        fn pthread_set_qos_class_self_np(qos_class: c_uint, relative_priority: c_int) -> c_int;
    }

    // Values of qos_class_t from <sys/qos.h>.
    const QOS_CLASS_UNSPECIFIED: c_uint = 0;
    const QOS_CLASS_UTILITY: c_uint = 0x11;

    /// Lowered threads are not raised again.
    pub(crate) enum Thread {}

    impl Thread {
        pub(crate) fn lower_current() -> Option<Self> {
            // SAFETY: both calls only read or change the quality-of-service class of the calling
            // thread, which this module never configures with explicit scheduling parameters.
            unsafe {
                let current = qos_class_self();
                if current == QOS_CLASS_UNSPECIFIED || current > QOS_CLASS_UTILITY {
                    pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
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
