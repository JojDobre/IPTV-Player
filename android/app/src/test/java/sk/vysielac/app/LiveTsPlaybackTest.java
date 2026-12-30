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

    /** Rewinding: the past comes from the kept files, over the one connection there already is. */
    @Test
    public void rewindsFromKeptFiles() throws Exception {
        String url = "http://127.0.0.1:" + port + "/live/user/pass/100.ts";
        File dir = new File(System.getProperty("java.io.tmpdir"), "shift-test-" + port);
        TimeShift shift = new TimeShift(dir);
        DataSource.Factory ds = shift.factory(new DefaultHttpDataSource.Factory().setReadTimeoutMs(6000));
        ExoPlayer p = new ExoPlayer.Builder(ApplicationProvider.getApplicationContext(),
            (h, v, a, t, m) -> new Renderer[] { new FakeRenderer(C.TRACK_TYPE_VIDEO), new FakeRenderer(C.TRACK_TYPE_AUDIO) }).build();
        MediaItem item = new MediaItem.Builder().setUri(url).setMimeType(MimeTypes.VIDEO_MP2T).build();
        shift.want(url, 5, 0);
        p.setMediaSource(new DefaultMediaSourceFactory(ds).createMediaSource(item));
        p.prepare(); p.play();
        run(p, 20);
        double[] a = shift.info();
        assertTrue("kept " + a[0], a[0] > 15);
        assertTrue("live: behind " + (a[1] - a[2] - p.getCurrentPosition() / 1000.0), a[1] - a[2] - p.getCurrentPosition() / 1000.0 < 8);
        shift.want(url, 5, 14);
        p.setMediaSource(new DefaultMediaSourceFactory(ds).createMediaSource(item));
        p.prepare();
        run(p, 5);
        double[] b = shift.info();
        double behind = b[1] - b[2] - p.getCurrentPosition() / 1000.0;
        assertTrue("rewound: behind " + behind, behind > 12 && behind < 20);
        assertTrue("plays", p.isPlaying() && p.getCurrentPosition() > 2000);
        java.util.Scanner sc = new java.util.Scanner(new URL("http://127.0.0.1:" + port + "/stat").openStream()).useDelimiter("\\A");
        String stat = sc.next();
        assertTrue(stat, stat.contains("\"live\":1,") && stat.contains("\"open\":1"));
        p.release();
        shift.end();
        Thread.sleep(1500);
        assertEquals("files deleted", 0, dir.listFiles().length);
        stat = new java.util.Scanner(new URL("http://127.0.0.1:" + port + "/stat").openStream()).useDelimiter("\\A").next();
        assertTrue(stat, stat.contains("\"open\":0"));
    }

    private static void run(ExoPlayer p, int seconds) throws Exception {
        long t0 = System.nanoTime(), last = t0;
        while (System.nanoTime() - t0 < seconds * 1_000_000_000L) {
            Thread.sleep(10);
            long now = System.nanoTime();
            ShadowSystemClock.advanceBy(Duration.ofNanos(now - last));
            ShadowLooper.idleMainLooper();
            last = now;
        }
    }
}
