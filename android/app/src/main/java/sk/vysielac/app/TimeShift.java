package sk.vysielac.app;

import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.TransferListener;

import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * Rewinding live TV without the provider's archive. The last minutes of the channel being watched are kept in
 * temporary files; the player reads from them, live or from any earlier moment, while one connection to the provider
 * keeps filling them. The PC relay does the same in server/timeshift.js – keep the two in step.
 *
 * One TimeShift belongs to one player (picture).
 */
@OptIn(markerClass = UnstableApi.class)
final class TimeShift {
    private static final int CHUNK = 16 << 20;
    private static final double JOIN = 6;   // seconds of the past a player joining live gets, so that it starts at once

    private final File dir;
    private String key = "";
    private double back = 0, start = 0;
    private int minutes = 0;
    @Nullable private Session session;
    @Nullable private Thread closing;

    TimeShift(File dir) {
        this.dir = dir;
        File[] old = dir.listFiles();   // left behind when the app was killed
        if (old != null) for (File f : old) f.delete();
    }

    /** What the player opens next: this channel, this many seconds back. Another channel ends the previous one at once. */
    synchronized void want(String key, int minutes, double back) {
        if (!key.equals(this.key) || minutes <= 0) end();
        this.key = key; this.minutes = minutes; this.back = back;
    }

    synchronized void end() { release(); key = ""; }

    /** Lets go of the provider and the files; the next open of the same channel starts afresh. */
    synchronized void release() {
        if (session != null) { session.close(); closing = session; }
        session = null; start = 0;
    }

    /** { seconds that can be played again, the newest moment, where the player's zero is } on the channel's own clock. */
    @Nullable synchronized double[] info() {
        if (session == null || session.over) return null;
        synchronized (session) { return new double[] { session.edge - session.earliest(), session.edge, start }; }
    }

    DataSource.Factory factory(DataSource.Factory http) { return () -> new Source(new LiveTsDataSource(http.createDataSource())); }

    @Nullable private synchronized Session current(DataSpec spec) {
        return session != null && !session.over && spec.position == 0 && spec.uri.toString().equals(key) ? session : null;
    }

    /** Null when this cannot be kept (no room, not live TV): the player then reads straight from the provider. */
    @Nullable private synchronized Session begin(DataSpec spec, LiveTsDataSource src) {
        if (minutes <= 0 || !spec.uri.toString().equals(key)) return null;
        dir.mkdirs();
        long free = dir.getUsableSpace();
        if (free < 700L << 20) return null;
        release();
        session = new Session(src, minutes * 60.0, Math.min(8L << 30, free / 2));
        session.start();
        return session;
    }

    private static final class Mark { final double t; final long off; final boolean key; Mark(double t, long off, boolean key) { this.t = t; this.off = off; this.key = key; } }
    private static final class Chunk { final File file; final RandomAccessFile f; final long start; int len; Chunk(File file, long start) throws IOException { this.file = file; this.f = new RandomAccessFile(file, "rw"); this.start = start; } }

    private static int seq = 0;

    /** One channel being watched; the thread keeps filling the files. */
    private final class Session extends Thread {
        private final LiveTsDataSource src;
        private final double keep;
        private final long max;
        private final ArrayList<Chunk> chunks = new ArrayList<>();
        private final ArrayList<Mark> index = new ArrayList<>();
        private long end = 0, raw = 0;
        private int clock = -1, pmtPid = -1;
        private boolean video = false;
        private byte[] pat = null;
        private final ArrayList<byte[]> pmt = new ArrayList<>();
        double edge = 0;
        volatile boolean over = false;
        private volatile boolean closed = false;

        Session(LiveTsDataSource src, double keep, long max) { super("live-keep"); this.src = src; this.keep = keep; this.max = max; }

        double earliest() { return index.isEmpty() ? 0 : index.get(0).t; }

        @Override
        public void run() {
            byte[] b = new byte[188 * 256], part = new byte[188 * 257];
            int have = 0;
            try {
                while (!closed) {
                    int n = src.read(b, 0, b.length);
                    if (n < 0) break;
                    // The source passes whole packets on, but its pieces may be cut anywhere.
                    int at = 0;
                    while (at < n) {
                        int k = Math.min(n - at, part.length - have);
                        System.arraycopy(b, at, part, have, k); have += k; at += k;
                        int whole = have - have % 188;
                        if (whole > 0) { append(part, whole); System.arraycopy(part, whole, part, 0, have - whole); have -= whole; }
                    }
                }
            } catch (IOException ignored) { }   // the provider or the disk gave up: the player plays what is left and starts again
            try { src.close(); } catch (IOException ignored) { }
            synchronized (this) { over = true; notifyAll(); if (closed) drop(); }
        }

        private synchronized void append(byte[] b, int n) throws IOException {
            if (closed) return;
            scan(b, n);
            Chunk c = chunks.isEmpty() ? null : chunks.get(chunks.size() - 1);
            if (c == null || c.len >= CHUNK) chunks.add(c = new Chunk(new File(dir, "live" + (++seq) + ".ts"), end));
            c.f.seek(c.len);
            c.f.write(b, 0, n);
            c.len += n; end += n;
            while (chunks.size() > 2) {
                long next = chunks.get(1).start;
                int i = 0;
                while (i < index.size() && index.get(i).off < next) i++;
                if (end - chunks.get(0).start <= max && (i == index.size() || edge - index.get(i).t < keep)) break;
                Chunk o = chunks.remove(0);
                o.f.close(); o.file.delete();
                if (i < index.size()) index.subList(0, i).clear();
            }
            notifyAll();
        }

        /** Times of the pictures (or of the sound on radio), and the tables a player needs at the start. */
        private void scan(byte[] b, int n) {
            for (int p = 0; p + 188 <= n; p += 188) {
                int pid = ((b[p + 1] & 0x1f) << 8) | (b[p + 2] & 255), afc = (b[p + 3] >> 4) & 3;
                boolean first = (b[p + 1] & 0x40) != 0;
                int o = p + 4 + ((afc & 2) != 0 ? 1 + (b[p + 4] & 255) : 0);
                if (pid == 0 && first && o < p + 180) {
                    pat = java.util.Arrays.copyOfRange(b, p, p + 188);
                    int s = o + 1 + (b[o] & 255);
                    for (int i = s + 8; i + 4 <= p + 188; i += 4) if (((b[i] & 255) << 8 | (b[i + 1] & 255)) != 0) { pmtPid = ((b[i + 2] & 0x1f) << 8) | (b[i + 3] & 255); break; }
                } else if (pid == pmtPid) {
                    if (first) pmt.clear();
                    if (first || !pmt.isEmpty() && pmt.size() < 8) pmt.add(java.util.Arrays.copyOfRange(b, p, p + 188));
                }
                long t = TsSplice.startOf(b, p);
                if (t < 0) continue;
                boolean vid = (b[o + 3] & 0xf0) == 0xe0;
                if (clock < 0 || vid && !video) { clock = pid; video = vid; raw = t; }
                if (pid != clock) continue;
                double d = TsSplice.diff(t, raw) / 90000.0;
                if (d > 0 || d < -30) { raw = t; if (d > 0) edge += Math.min(d, 60); }
                boolean k = (afc & 2) != 0 && b[p + 4] != 0 && (b[p + 5] & 0x40) != 0;
                Mark last = index.isEmpty() ? null : index.get(index.size() - 1);
                if (last == null || edge - last.t >= 0.4 || k && !last.key) index.add(new Mark(edge, end + p, k));
            }
        }

        /** Where to start reading for a moment: the last whole picture before it. */
        private Mark at(double t) {
            int lo = 0, hi = index.size() - 1;
            if (hi < 0) return new Mark(0, chunks.isEmpty() ? 0 : chunks.get(0).start, false);
            while (lo < hi) { int m = (lo + hi + 1) / 2; if (index.get(m).t <= t) lo = m; else hi = m - 1; }
            for (int i = lo; i >= 0 && index.get(lo).t - index.get(i).t < 8; i--) if (index.get(i).key) return index.get(i);
            return index.get(lo);
        }

        void close() {
            closed = true;   // the thread notices with the next data, closes the connection and deletes the files
            interrupt();
            synchronized (this) { if (over) drop(); notifyAll(); }
        }

        private void drop() {
            for (Chunk c : chunks) { try { c.f.close(); } catch (IOException ignored) { } c.file.delete(); }
            chunks.clear();
        }
    }

    /** What the player reads from: the kept channel, or the provider itself when it is not being kept. */
    private final class Source implements DataSource {
        private final LiveTsDataSource live;
        @Nullable private Session s;
        private Uri uri;
        private long off;
        private byte[] head;
        private int headAt;
        private boolean direct;

        Source(LiveTsDataSource live) { this.live = live; }

        @Override
        public void addTransferListener(@NonNull TransferListener l) { live.addTransferListener(l); }

        @Override
        public long open(@NonNull DataSpec spec) throws IOException {
            uri = spec.uri; direct = false; head = null; headAt = 0;
            s = current(spec);
            boolean fresh = s == null;
            if (fresh) {
                // Many subscriptions allow one connection: the previous channel's has to be gone first.
                Thread old;
                synchronized (TimeShift.this) { old = closing; closing = null; }
                if (old != null) try { old.join(1500); } catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new InterruptedIOException(); }
                long len = live.open(spec);
                s = len == C.LENGTH_UNSET && spec.position == 0 ? begin(spec, live) : null;
                if (s == null) { direct = true; return len; }
            }
            double b;
            synchronized (TimeShift.this) { b = fresh ? 0 : back; back = 0; }   // a reconnect of the player goes to live
            Mark m;
            synchronized (s) {
                while (s.index.isEmpty() && !s.over && s.end < 500_000) pause(s);
                m = s.at(b > 0 ? s.edge - b : s.edge - JOIN);
                off = m.off;
                if (off > 0 && s.pat != null && !s.pmt.isEmpty()) {
                    head = new byte[188 * (1 + s.pmt.size())];
                    System.arraycopy(s.pat, 0, head, 0, 188);
                    for (int i = 0; i < s.pmt.size(); i++) System.arraycopy(s.pmt.get(i), 0, head, 188 * (i + 1), 188);
                }
            }
            synchronized (TimeShift.this) { if (session == s) start = m.t; }
            return C.LENGTH_UNSET;
        }

        @Override
        public int read(@NonNull byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (direct || s == null) return live.read(buffer, offset, length);
            if (head != null) {
                int n = Math.min(length, head.length - headAt);
                System.arraycopy(head, headAt, buffer, offset, n);
                headAt += n;
                if (headAt == head.length) head = null;
                return n;
            }
            synchronized (s) {
                for (;;) {
                    for (Chunk c : s.chunks) {
                        if (off >= c.start + c.len) continue;
                        if (off < c.start) off = c.start;   // paused for longer than what is kept
                        c.f.seek(off - c.start);
                        int n = c.f.read(buffer, offset, (int) Math.min(length, c.start + c.len - off));
                        if (n > 0) { off += n; return n; }
                    }
                    if (s.over || s.closed) return C.RESULT_END_OF_INPUT;
                    pause(s);
                }
            }
        }

        private void pause(Session s) throws InterruptedIOException {
            try { s.wait(); } catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new InterruptedIOException(); }
        }

        @Nullable @Override
        public Uri getUri() { return uri; }

        @NonNull @Override
        public Map<String, List<String>> getResponseHeaders() { return direct ? live.getResponseHeaders() : Collections.emptyMap(); }

        @Override
        public void close() throws IOException { if (direct || s == null) live.close(); s = null; }
    }
}
