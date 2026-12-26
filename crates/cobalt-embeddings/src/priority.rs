//! Background CPU priority for indexing threads.
//!
//! Lowered threads still use idle cores at full speed; they only yield when other work wants the
//! same cores. On Linux, nice values only compete inside one CPU cgroup, and most desktops give
//! every app (often every terminal tab) its own: a compile started there still gets an equal
//! share against all of Cobalt, whatever the priority of these threads.
//!
//! Only work run inside [`as_background`] embeds at background priority. Searches and saves
//! keep normal priority, because someone is waiting for them. They still share the model, the
//! CPU slots and the ONNX worker threads with background work, so while one is in progress a
//! [`Foreground`] raises the lowered threads back wherever the OS allows it (Windows, macOS).
//! Linux does not; nice values are proportional shares there, so a lowered thread that a search
//! waits for slows the search down but does not stall it.

use std::sync::{Mutex, MutexGuard, PoisonError};

use cobalt_core::error::{CobaltError, Result};
use tokio::sync::{OnceCell, mpsc, oneshot};

mod os;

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
                let _background = lower_current_thread();
                while let Some(task) = receive.blocking_recv() {
                    // A panic drops the task's result sender, which reports an error to its caller.
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task));
                }
            })?;
        Ok(send)
    }
}

/// Lowered threads that can be raised again, and the foreground work that needs them raised.
struct Lowered {
    threads: Vec<(u64, os::Thread)>,
    next_id: u64,
    foreground: usize,
}

static LOWERED: Mutex<Lowered> = Mutex::new(Lowered {
    threads: Vec::new(),
    next_id: 0,
    foreground: 0,
});

fn lowered() -> MutexGuard<'static, Lowered> {
    LOWERED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps a lowered thread known for raising; hold it for the rest of the thread's life.
#[must_use]
pub(crate) struct BackgroundGuard(Option<u64>);

impl Drop for BackgroundGuard {
    fn drop(&mut self) {
        if let Some(id) = self.0 {
            lowered().threads.retain(|(thread, _)| *thread != id);
        }
    }
}

/// Lowers the calling thread to background priority. Best effort, and never raises a
/// priority that is already lower.
pub(crate) fn lower_current_thread() -> BackgroundGuard {
    let Some(mut thread) = os::Thread::lower_current() else {
        return BackgroundGuard(None);
    };
    let mut lowered = lowered();
    if lowered.foreground > 0 {
        thread.raise();
    }
    let id = lowered.next_id;
    lowered.next_id += 1;
    lowered.threads.push((id, thread));
    BackgroundGuard(Some(id))
}

/// Work someone is waiting for, such as a search or a save. While any is in progress, lowered
/// threads run at their original priority where the OS can raise them again, because that work
/// may wait for a slot that background work holds and runs its operations on the shared ONNX
/// worker threads, which wait for one another.
pub(crate) struct Foreground(());

impl Foreground {
    pub(crate) fn enter() -> Self {
        let mut lowered = lowered();
        lowered.foreground += 1;
        if lowered.foreground == 1 {
            lowered
                .threads
                .iter_mut()
                .for_each(|(_, thread)| thread.raise());
        }
        Self(())
    }
}

impl Drop for Foreground {
    fn drop(&mut self) {
        let mut lowered = lowered();
        lowered.foreground -= 1;
        if lowered.foreground == 0 {
            lowered
                .threads
                .iter_mut()
                .for_each(|(_, thread)| thread.lower());
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    #[cfg(target_os = "linux")]
    use os::BACKGROUND_NICE;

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
            let _first = lower_current_thread();
            let _second = lower_current_thread();
            current_nice()
        })
        .join()
        .unwrap();
        assert_eq!(lowered, caller.max(BACKGROUND_NICE));
        assert_eq!(current_nice(), caller);
    }

    /// Whether the lowered thread `id` currently runs at its original priority.
    fn raised(id: Option<u64>) -> Option<bool> {
        let lowered = lowered();
        let (_, thread) = lowered
            .threads
            .iter()
            .find(|(thread, _)| Some(*thread) == id)?;
        Some(thread.is_raised())
    }

    #[test]
    fn foreground_raises_lowered_threads_until_the_last_one_ends() {
        let (registered, id) = std::sync::mpsc::sync_channel(0);
        let (finish, finished) = std::sync::mpsc::sync_channel::<()>(0);
        let thread = std::thread::spawn(move || {
            let guard = lower_current_thread();
            registered.send(guard.0).unwrap();
            finished.recv().unwrap();
        });
        let id = id.recv().unwrap();
        // Only systems that can raise a lowered thread again keep track of it.
        assert_eq!(id.is_some(), cfg!(any(windows, target_os = "macos")));
        assert_ne!(raised(id), Some(true));
        let first = Foreground::enter();
        let second = Foreground::enter();
        assert_ne!(raised(id), Some(false));
        drop(first);
        assert_ne!(raised(id), Some(false));
        drop(second);
        assert_ne!(raised(id), Some(true));
        finish.send(()).unwrap();
        thread.join().unwrap();
        assert_eq!(raised(id), None, "an exited thread must be forgotten");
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
