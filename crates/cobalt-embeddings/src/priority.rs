//! Background CPU priority for indexing threads.
//!
//! Lowered threads still use idle cores at full speed; they only yield when the user's own
//! work (a compile, a game) wants the same cores.
//!
//! Only work run inside [`as_background`] embeds at background priority. Searches and saves
//! keep normal priority, because someone is waiting for them.

use cobalt_core::error::{CobaltError, Result};
use tokio::sync::{OnceCell, mpsc, oneshot};

/// Nice value for background threads on Linux.
#[cfg(target_os = "linux")]
const BACKGROUND_NICE: std::ffi::c_int = 5;

tokio::task_local! {
    static BACKGROUND: ();
}

/// Runs `work` as background indexing: local embeddings that this task requests inside it run
/// at background priority. Tasks spawned from it do not inherit this and run at normal priority.
pub async fn as_background<F: Future>(work: F) -> F::Output {
    BACKGROUND.scope((), work).await
}

/// Whether the current task runs inside [`as_background`].
pub fn is_background() -> bool {
    BACKGROUND.try_with(|()| ()).is_ok()
}

type Task = Box<dyn FnOnce() + Send>;

/// A dedicated thread, started on first use, that runs queued work at background priority.
/// The thread ends once this value is dropped and its queued work is done.
pub struct BackgroundThread {
    name: &'static str,
    tasks: OnceCell<mpsc::Sender<Task>>,
}

impl BackgroundThread {
    pub const fn new(name: &'static str) -> Self {
        Self {
            name,
            tasks: OnceCell::const_new(),
        }
    }

    /// Runs `work` on this thread and returns its result. Work whose caller stops waiting
    /// before it starts is skipped.
    pub async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T> {
        let tasks = self
            .tasks
            .get_or_try_init(|| async { self.start() })
            .await?;
        let (send, receive) = oneshot::channel();
        tasks
            .send(Box::new(move || {
                if !send.is_closed() {
                    let _ = send.send(work());
                }
            }))
            .await
            .map_err(|error| CobaltError::Internal(error.to_string()))?;
        receive
            .await
            .map_err(|_| CobaltError::Internal(format!("{} work did not finish", self.name)))
    }

    fn start(&self) -> Result<mpsc::Sender<Task>> {
        let (send, mut receive) = mpsc::channel::<Task>(1);
        std::thread::Builder::new()
            .name(self.name.into())
            .spawn(move || {
                lower_current_thread_priority();
                while let Some(task) = receive.blocking_recv() {
                    // A panic drops the task's result sender, which reports an error to its caller.
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task));
                }
            })?;
        Ok(send)
    }
}

/// Lowers the calling thread to background priority. Best effort, and never raises a
/// priority that is already lower.
pub(crate) fn lower_current_thread_priority() {
    #[cfg(target_os = "linux")]
    {
        use std::ffi::{c_int, c_uint};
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
    }
    #[cfg(windows)]
    {
        use std::ffi::{c_int, c_void};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentThread() -> *mut c_void;
            fn GetThreadPriority(thread: *mut c_void) -> c_int;
            fn SetThreadPriority(thread: *mut c_void, priority: c_int) -> c_int;
        }
        const THREAD_PRIORITY_BELOW_NORMAL: c_int = -1;
        // SAFETY: GetCurrentThread returns a pseudo handle for the calling thread that needs no
        // closing; the other calls only read or change that thread's priority. A failed read
        // returns a large sentinel, which only leads to a harmless attempt to lower it.
        unsafe {
            let thread = GetCurrentThread();
            if GetThreadPriority(thread) > THREAD_PRIORITY_BELOW_NORMAL {
                SetThreadPriority(thread, THREAD_PRIORITY_BELOW_NORMAL);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_int, c_uint};
        unsafe extern "C" {
            fn qos_class_self() -> c_uint;
            fn pthread_set_qos_class_self_np(qos_class: c_uint, relative_priority: c_int) -> c_int;
        }
        // Values of qos_class_t from <sys/qos.h>.
        const QOS_CLASS_UNSPECIFIED: c_uint = 0;
        const QOS_CLASS_UTILITY: c_uint = 0x11;
        // SAFETY: both calls only read or change the quality-of-service class of the calling
        // thread, which this module never configures with explicit scheduling parameters.
        unsafe {
            let current = qos_class_self();
            if current == QOS_CLASS_UNSPECIFIED || current > QOS_CLASS_UTILITY {
                pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
            }
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// Reads the nice value of the calling thread from procfs.
    #[cfg(target_os = "linux")]
    fn current_nice() -> i32 {
        let stat = std::fs::read_to_string("/proc/thread-self/stat").unwrap();
        // Fields after the parenthesized name start at field 3; nice is field 19.
        let fields: Vec<_> = stat
            .rsplit_once(')')
            .unwrap()
            .1
            .split_whitespace()
            .collect();
        fields[16].parse().unwrap()
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn lowers_only_the_calling_thread_and_is_idempotent() {
        let caller = current_nice();
        let lowered = std::thread::spawn(|| {
            lower_current_thread_priority();
            lower_current_thread_priority();
            current_nice()
        })
        .join()
        .unwrap();
        assert_eq!(lowered, caller.max(BACKGROUND_NICE));
        assert_eq!(current_nice(), caller);
    }

    #[tokio::test]
    async fn only_work_inside_as_background_is_background() {
        assert!(!is_background());
        let (inside, spawned) = as_background(async {
            let spawned = tokio::spawn(async { is_background() });
            (is_background(), spawned.await.unwrap())
        })
        .await;
        assert!(inside);
        assert!(!spawned, "spawned tasks must fall back to normal priority");
        assert!(!is_background());
    }

    #[tokio::test]
    async fn background_thread_runs_queued_work_and_survives_panics() {
        static WORKER: BackgroundThread = BackgroundThread::new("cobalt-test-bg");
        let name = WORKER
            .run(|| std::thread::current().name().map(str::to_owned))
            .await
            .unwrap();
        assert_eq!(name.as_deref(), Some("cobalt-test-bg"));
        assert!(
            WORKER
                .run(|| -> u8 { panic!("task panics") })
                .await
                .is_err()
        );
        assert_eq!(WORKER.run(|| 7).await.unwrap(), 7);
        #[cfg(target_os = "linux")]
        assert_eq!(
            WORKER.run(current_nice).await.unwrap(),
            current_nice().max(BACKGROUND_NICE)
        );
    }
}
