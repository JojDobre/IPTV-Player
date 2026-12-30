package sk.vysielac.app;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Joins two connections to the same live MPEG-TS channel into one stream the player never notices.
 * Providers end a live connection now and then (session limits, a restarted server). A new connection usually
 * starts a few seconds back; everything the player already has is dropped, by the timestamp of each track.
 * When the new connection counts time differently (from zero, or after a long gap), its timestamps are shifted.
 * The PC relay does the same in server/ts-splice.js – keep the two in step.
 */
final class TsSplice {
    private static final int N = 188;
    private static final long WRAP = 1L << 33, MAX_BACK = 60 * 90000L, MAX_GAP = 10 * 90000L, STEP = 3600;   // 90 kHz ticks
    private static final long PATIENCE = 400;   // ms: what the player already has comes in one burst; at the speed of live it is not a repeat

    private byte[] part = new byte[0];
    private final Map<Integer, Long> last = new HashMap<>(), prev = new HashMap<>();
    private Set<Integer> known = new HashSet<>(), wait = null;
    private long off = 0, t0 = -1, now = 0, first = -1;
    private int strange = 0;
    private boolean joined = false;
    /** The new connection carries something else than the old one. */
    boolean bad = false;

    /** Whole packets to pass on, after push(): out[0..length). */
    byte[] out = new byte[65536];
    int length = 0;

    /** A new connection starts: from here on, only what follows the data already passed on. */
    void restart() {
        part = new byte[0];
        // The last picture of the old connection is probably cut in half, so it is taken again from the new one.
        if (wait == null) last.putAll(prev);
        known = new HashSet<>(last.keySet());
        wait = new HashSet<>(known);
        strange = 0; joined = false; t0 = -1; first = -1;
    }

    void push(byte[] chunk, int len, long nowMs) {
        if (wait != null && t0 < 0) t0 = nowMs;
        now = nowMs;
        byte[] b = new byte[part.length + len];
        System.arraycopy(part, 0, b, 0, part.length);
        System.arraycopy(chunk, 0, b, part.length, len);
        if (out.length < b.length) out = new byte[b.length + 65536];
        length = 0;
        int p = 0;
        while (p + N <= b.length && !bad) {
            if (b[p] != 0x47) {
                do p++; while (p < b.length && !(b[p] == 0x47 && (p + N >= b.length || b[p + N] == 0x47)));
                continue;
            }
            if (keep(b, p)) { System.arraycopy(b, p, out, length, N); length += N; }
            p += N;
        }
        part = java.util.Arrays.copyOfRange(b, Math.min(p, b.length), b.length);
    }

    private boolean keep(byte[] b, int p) {
        int pid = ((b[p + 1] & 0x1f) << 8) | (b[p + 2] & 0xff);
        long raw = startOf(b, p);
        boolean waiting = wait != null && wait.contains(pid);
        if (raw < 0) { if (!waiting && off != 0) shift(b, p); return !waiting; }
        long t = add(raw, off);
        if (waiting) {
            long l = last.get(pid), d = diff(t, l);
            if (!joined && (d < -MAX_BACK || d > MAX_GAP || d <= 0 && slow(t))) {
                off = diff(add(l, STEP), raw);
                t = add(raw, off);
            } else if (d <= 0) return false;
            wait.remove(pid);
            joined = true;
            if (wait.isEmpty()) wait = null;
        } else if (wait != null && !joined && !known.contains(pid) && ++strange > 50) { bad = true; return false; }   // other tracks than before
        if (off != 0) shift(b, p);
        Long l = last.put(pid, t);
        if (l != null) prev.put(pid, l);
        return true;
    }

    /** Is the repeated part arriving no faster than live? Then those are new pictures with old numbers. */
    private boolean slow(long t) {
        if (first < 0) first = t;
        long ms = now - t0;
        return ms > PATIENCE && diff(t, first) / 90.0 < ms * 1.5;
    }

    /** a - b for 33-bit timestamps that wrap around. */
    private static long diff(long a, long b) {
        long d = (a - b) % WRAP;
        if (d > WRAP / 2) d -= WRAP;
        if (d < -WRAP / 2) d += WRAP;
        return d;
    }

    private static long add(long t, long off) { return ((t + off) % WRAP + WRAP) % WRAP; }

    /** Start of the payload of a packet that begins a picture or sound with a timestamp, or -1. */
    private static int pes(byte[] b, int p) {
        int afc = (b[p + 3] >> 4) & 3;
        if ((b[p + 1] & 0x40) == 0 || (afc & 1) == 0) return -1;
        int o = p + 4 + ((afc & 2) != 0 ? 1 + (b[p + 4] & 0xff) : 0);
        if (o + 14 > p + N || b[o] != 0 || b[o + 1] != 0 || b[o + 2] != 1 || (b[o + 7] & 0x80) == 0) return -1;
        return o;
    }

    /** Decoding time of the picture or sound that starts in this packet, or -1. */
    private static long startOf(byte[] b, int p) {
        int o = pes(b, p);
        return o < 0 ? -1 : (b[o + 7] & 0x40) != 0 && o + 19 <= p + N ? stamp(b, o + 14) : stamp(b, o + 9);
    }

    private static long stamp(byte[] b, int i) {
        return (long) ((b[i] >> 1) & 7) << 30 | (b[i + 1] & 0xffL) << 22 | (b[i + 2] & 0xfeL) << 14 | (b[i + 3] & 0xffL) << 7 | (b[i + 4] & 0xffL) >> 1;
    }

    private static void put(byte[] b, int i, long v) {
        b[i] = (byte) ((b[i] & 0xf1) | (int) (v >> 30 & 7) << 1);
        b[i + 1] = (byte) (v >> 22);
        b[i + 2] = (byte) ((v >> 14 & 0xfe) | 1);
        b[i + 3] = (byte) (v >> 7);
        b[i + 4] = (byte) ((v << 1 & 0xfe) | 1);
    }

    /** Moves the clock reference and the picture's or sound's times in one packet. */
    private void shift(byte[] b, int p) {
        if ((b[p + 3] & 0x20) != 0 && (b[p + 4] & 0xff) >= 7 && (b[p + 5] & 0x10) != 0) {
            int i = p + 6;
            long v = add((b[i] & 0xffL) << 25 | (b[i + 1] & 0xffL) << 17 | (b[i + 2] & 0xffL) << 9 | (b[i + 3] & 0xffL) << 1 | (b[i + 4] & 0xffL) >> 7, off);
            b[i] = (byte) (v >> 25); b[i + 1] = (byte) (v >> 17); b[i + 2] = (byte) (v >> 9); b[i + 3] = (byte) (v >> 1);
            b[i + 4] = (byte) ((b[i + 4] & 0x7f) | (int) (v & 1) << 7);
        }
        int o = pes(b, p);
        if (o < 0) return;
        put(b, o + 9, add(stamp(b, o + 9), off));
        if ((b[o + 7] & 0x40) != 0 && o + 19 <= p + N) put(b, o + 14, add(stamp(b, o + 14), off));
    }
}
