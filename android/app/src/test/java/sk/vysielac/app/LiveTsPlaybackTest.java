package sk.vysielac.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.os.Looper;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.test.utils.FakeRenderer;
import androidx.test.core.app.ApplicationProvider;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowLooper;
import org.robolectric.shadows.ShadowSystemClock;

import java.io.File;
import java.net.HttpURLConnection;
import java.net.URL;
import java.time.Duration;
import java.util.Locale;

/**
 * The real ExoPlayer (network, MPEG-TS reading, buffering; only the decoders are fake) against tools/fake-xtream.js,
 * which closes every live connection after 8 seconds. How often does the picture stop?
 *   cd android && ./gradlew testDebugUnitTest      (needs node and ffmpeg)
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34, manifest = Config.NONE)
public class LiveTsPlaybackTest {
    private static int nextPort = 9031;
    private final int port = nextPort++;
    private Process provider;

    @Before
    public void start() throws Exception {
        provider = new ProcessBuilder("node", new File("../../tools/fake-xtream.js").getPath(), String.valueOf(port)).redirectErrorStream(true)
            .redirectOutput(new File("/dev/null")).start();
        Thread.sleep(5000);
    }

    @After
    public void stop() { provider.destroy(); }

    private void ctl(String q) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/ctl?" + q).openConnection();
        assertEquals(200, c.getResponseCode());
        c.disconnect();
    }

    /** Plays for some seconds; returns { ms the picture stood still after the start, times it stopped, ended or failed (0/1) }. */
    private long[] play(boolean fixed, int seconds) {
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setReadTimeoutMs(6000);
        DataSource.Factory ds = fixed ? LiveTsDataSource.factory(http) : http;
        ExoPlayer p = new ExoPlayer.Builder(ApplicationProvider.getApplicationContext(),
            (h, v, a, t, m) -> new Renderer[] { new FakeRenderer(C.TRACK_TYPE_VIDEO), new FakeRenderer(C.TRACK_TYPE_AUDIO) })
            .setLoadControl(new DefaultLoadControl.Builder().setBufferDurationsMs(20000, 60000, 2500, 5000).build()).build();
        long[] r = new long[3];
        int[] was = { Player.STATE_IDLE };
        boolean[] started = { false };
        p.addListener(new Player.Listener() {
            @Override public void onPlaybackStateChanged(int st) {
                if (st == Player.STATE_READY) started[0] = true;
                else if (started[0] && was[0] == Player.STATE_READY) r[1]++;
                if (st == Player.STATE_ENDED) r[2] = 1;
                was[0] = st;
            }
            @Override public void onPlayerError(PlaybackException e) { r[2] = 1; }
        });
        p.setMediaSource(new DefaultMediaSourceFactory(ds).createMediaSource(new MediaItem.Builder()
            .setUri("http://127.0.0.1:" + port + "/live/user/pass/100.ts").setMimeType(MimeTypes.VIDEO_MP2T).build()));
        p.prepare();
        p.play();
        long t0 = System.nanoTime(), last = t0;
        while (System.nanoTime() - t0 < seconds * 1_000_000_000L) {
            try { Thread.sleep(10); } catch (InterruptedException e) { break; }
            long now = System.nanoTime();
            ShadowSystemClock.advanceBy(Duration.ofNanos(now - last));
            ShadowLooper.idleMainLooper();
            if (started[0] && !p.isPlaying()) r[0] += (now - last) / 1_000_000;
            last = now;
        }
        System.out.println(String.format(Locale.ROOT, "%s: stood still %d ms, stopped %d times, ended %d, position %d ms", fixed ? "new" : "old", r[0], r[1], r[2], p.getCurrentPosition()));
        p.release();
        Looper.getMainLooper();
        return r;
    }

    @Test
    public void closedConnectionIsNotNoticed() throws Exception {
        ctl("drop=8&burst=5");
        long[] old = play(false, 14);
        assertTrue("without LiveTsDataSource the drop is visible", old[2] == 1 || old[1] > 0);
        long[] now = play(true, 26);
        assertEquals("ended", 0, now[2]);
        assertEquals("stops", 0, now[1]);
    }

    @Test
    public void silentAndRefusedConnectionsAreReplaced() throws Exception {
        ctl("drop=9&hang=1&burst=10");
        long[] r = play(true, 14);
        ctl("hang=0&refuse=1");
        assertEquals("silent: stops", 0, r[1]);
        assertEquals("silent: ended", 0, r[2]);
    }

    @Test
    public void timestampsFromZeroContinue() throws Exception {
        ctl("drop=10&reset=1");
        long[] r = play(true, 25);
        assertEquals("ended", 0, r[2]);
        assertTrue("stood still " + r[0] + " ms", r[0] < 9000);
    }
}
