package sk.vysielac.app;

import android.net.Uri;
import android.os.SystemClock;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.TransferListener;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.util.List;
import java.util.Map;

/**
 * A live MPEG-TS channel for as long as the player wants it. ExoPlayer throws its whole reserve away when such a
 * connection breaks and starts again, which is a freeze of several seconds. Here a new connection is opened while
 * the player still plays from its reserve, and joined on without a seam (TsSplice).
 */
@OptIn(markerClass = UnstableApi.class)
final class LiveTsDataSource implements DataSource {
    private static final long[] RETRY = { 0, 500, 1000, 2000, 3000 };

    private final DataSource http;
    private DataSpec spec;
    private TsSplice splice;
    private final byte[] chunk = new byte[32 * 1024];
    private byte[] buf = chunk;                 // what is ready for the player: buf[at..end)
    private int at, end, fails;
    private long since;
    private boolean live, open, ended;

    LiveTsDataSource(DataSource http) { this.http = http; }

    static DataSource.Factory factory(DataSource.Factory http) { return () -> new LiveTsDataSource(http.createDataSource()); }

    @Override
    public void addTransferListener(@NonNull TransferListener l) { http.addTransferListener(l); }

    @Override
    public long open(@NonNull DataSpec s) throws IOException {
        spec = s; splice = null; at = end = 0; fails = 0; since = 0; ended = false;
        open = true;
        long len = http.open(s);
        // A file of a known length ends when it ends.
        live = len == C.LENGTH_UNSET && s.position == 0;
        return len;
    }

    @Override
    public int read(@NonNull byte[] buffer, int offset, int length) throws IOException {
        if (length == 0) return 0;
        for (;;) {
            if (at < end) {
                int n = Math.min(length, end - at);
                System.arraycopy(buf, at, buffer, offset, n);
                at += n;
                return n;
            }
            if (!live) return http.read(buffer, offset, length);
            if (ended) return C.RESULT_END_OF_INPUT;
            int n;
            IOException why = null;
            try { n = http.read(chunk, 0, chunk.length); }
            catch (InterruptedIOException e) { if (Thread.currentThread().isInterrupted()) throw e; n = -1; why = e; }
            catch (IOException e) { n = -1; why = e; }
            if (n > 0) {
                if (splice == null) {
                    if (chunk[0] != 0x47) { live = false; buf = chunk; at = 0; end = n; continue; }   // not MPEG-TS after all
                    splice = new TsSplice();
                }
                splice.push(chunk, n, SystemClock.elapsedRealtime());
                buf = splice.out; at = 0; end = splice.length;
                if (end > 0 && since == 0) since = SystemClock.elapsedRealtime();
                if (since > 0 && SystemClock.elapsedRealtime() - since > 3000) fails = 0;
                if (splice.bad) { end = 0; ended = true; }
            } else if (n < 0) reconnect(why);
        }
    }

    private void reconnect(@Nullable IOException why) throws IOException {
        if (splice == null) { if (why != null) throw why; ended = true; return; }
        while (fails < RETRY.length) {
            closeQuietly();
            try { Thread.sleep(RETRY[fails++]); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new InterruptedIOException(); }
            try {
                http.open(spec);
                open = true;
                since = 0;
                splice.restart();
                at = end = 0;
                return;
            } catch (IOException e) {
                if (Thread.currentThread().isInterrupted()) throw e;
            }
        }
        ended = true;   // the player plays out its reserve; the app then starts the channel again
    }

    private void closeQuietly() {
        if (open) try { http.close(); } catch (IOException ignored) { }
        open = false;
    }

    @Nullable @Override
    public Uri getUri() { return http.getUri(); }

    @NonNull @Override
    public Map<String, List<String>> getResponseHeaders() { return http.getResponseHeaders(); }

    @Override
    public void close() throws IOException { if (open) { open = false; http.close(); } }
}
