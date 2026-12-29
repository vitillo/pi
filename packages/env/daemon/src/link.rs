//! One client's link, as every mode speaking the wire protocol runs it (docs/protocol.md): the sync line, the frame
//! writer on a thread of its own, a ping every 5 seconds, and the end of the link when nothing arrived for 30 seconds
//! in which this process ran.
//! `serve`, the agent's env channels and `pi-env http` differ only in the operations they answer.

use crate::frame::{Frame, PING};
use crate::output::Output;
use serde_json::json;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::thread;
use std::time::Duration;

const PING_INTERVAL: Duration = Duration::from_secs(5);
/// How many pings in a row may go out with nothing arriving: 30 seconds. Counted in pings, not by a clock, because a
/// machine that froze (out of memory, asleep) wakes with the client's bytes still unread: the freeze is one ping long.
const SILENT_PINGS: u32 = 6;

/// Run a link over stdin and stdout: the sync line `PI-ENV <token>\n`, then `serve`'s frames until stdin ends.
/// `silent` runs once when no byte arrived for 30 seconds; without it, only the end of stdin ends the link.
pub fn stdio(
    token: &str,
    silent: Option<impl FnOnce() + Send + 'static>,
    serve: impl FnOnce(&Arc<Output>, &mut dyn Read) -> io::Result<()>,
) -> io::Result<()> {
    {
        let mut stdout = io::stdout().lock();
        writeln!(stdout, "PI-ENV {token}")?;
        stdout.flush()?;
    }
    run(
        io::stdin().lock(),
        || BufWriter::with_capacity(1 << 20, io::stdout().lock()),
        silent,
        serve,
    )
}

/// Run `serve` on frames from `input`, its replies going to the writer `writer` makes (on the writer's own thread),
/// with pings and, given `silent`, the silence limit: it runs once when no byte arrived for 30 seconds. Once `serve`
/// returned (input ended), the frames it queued are written before this returns.
pub fn run<W: Write>(
    input: impl Read,
    writer: impl FnOnce() -> W + Send + 'static,
    mut silent: Option<impl FnOnce() + Send + 'static>,
    serve: impl FnOnce(&Arc<Output>, &mut dyn Read) -> io::Result<()>,
) -> io::Result<()> {
    let output = Arc::new(Output::default());
    let writer = {
        let output = output.clone();
        thread::spawn(move || output.run(&mut writer()))
    };
    let unanswered = Arc::new(AtomicU32::new(0));
    let ended = Arc::new(AtomicBool::new(false));
    {
        let output = output.clone();
        let unanswered = unanswered.clone();
        let ended = ended.clone();
        thread::spawn(move || {
            loop {
                thread::sleep(PING_INTERVAL);
                if ended.load(Ordering::SeqCst) {
                    return;
                }
                output.control(Frame::new(PING, 0, json!({})));
                if unanswered.fetch_add(1, Ordering::Relaxed) >= SILENT_PINGS
                    && let Some(silent) = silent.take()
                {
                    silent();
                    return;
                }
            }
        });
    }
    let mut input = BufReader::with_capacity(
        1 << 20,
        Seen {
            inner: input,
            unanswered,
        },
    );
    let result = serve(&output, &mut input);
    ended.store(true, Ordering::SeqCst);
    output.close();
    let _ = writer.join();
    result
}

/// Input that restarts the count of unanswered pings when bytes arrive, so a large frame arriving slowly counts as a
/// live client.
struct Seen<R> {
    inner: R,
    unanswered: Arc<AtomicU32>,
}

impl<R: Read> Read for Seen<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buffer)?;
        if read > 0 {
            self.unanswered.store(0, Ordering::Relaxed);
        }
        Ok(read)
    }
}
