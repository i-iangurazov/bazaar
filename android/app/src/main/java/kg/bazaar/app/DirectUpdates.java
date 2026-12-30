package kg.bazaar.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

// Native only: no JavaScript entry point and no URL or path supplied by the web page.
final class DirectUpdates {
    private static final long PERIOD = TimeUnit.HOURS.toMillis(6);
    private static final long RETRY = TimeUnit.MINUTES.toMillis(30);
    private final Activity activity;
    private final SharedPreferences prefs;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Runnable check = this::check;
    private final File apk;
    private boolean active, busy, closed;
    private AlertDialog dialog;
    private UpdateArtifact candidate;

    DirectUpdates(Activity activity) {
        this.activity = activity;
        prefs = activity.getSharedPreferences("app-updates", Context.MODE_PRIVATE);
        apk = new File(activity.getCacheDir(), "bazaar-updates/update.apk");
    }

    void resume() {
        active = true;
        // Android can kill the app when the install-sources permission changes.
        long until = prefs.getLong("returnUntil", 0);
        if (until != 0) prefs.edit().remove("returnUntil").apply();
        long left = until - System.currentTimeMillis();
        if (left > 0 && left <= TimeUnit.MINUTES.toMillis(10)) {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                schedule(RETRY);
                return;
            }
            try {
                candidate = new UpdateArtifact(prefs.getString("version", ""), prefs.getInt("build", 0),
                        prefs.getInt("size", 0), prefs.getString("hash", ""));
                launch();
            } catch (IOException e) { failed(true); }
        } else {
            long remaining = prefs.getLong("next", 0) - System.currentTimeMillis();
            ui.postDelayed(check, Math.max(12000L, Math.min(PERIOD, remaining)));
        }
    }

    void pause() {
        active = false;
        ui.removeCallbacks(check);
    }

    void close() {
        closed = true;
        pause();
        worker.shutdownNow();
        if (dialog != null) dialog.dismiss();
    }

    private void schedule(long delay) {
        prefs.edit().putLong("next", System.currentTimeMillis() + delay).apply();
        ui.removeCallbacks(check);
        if (active) ui.postDelayed(check, delay);
    }

    private void check() {
        if (!active) return;
        if (busy || (dialog != null && dialog.isShowing())) { schedule(RETRY); return; }
        busy = true;
        worker.execute(() -> {
            try {
                PackageInfo installed = installed();
                JSONObject json = new JSONObject(UpdateArtifact.metadata());
                UpdateArtifact update = new UpdateArtifact(json.getString("version"),
                        json.getInt("build"), json.getInt("size"), json.getString("sha256"));
                if (update.build <= versionCode(installed)) {
                    apk.delete();
                    ui.post(() -> finish(null, false));
                    return;
                }
                ConnectivityManager network = activity.getSystemService(ConnectivityManager.class);
                if (!update.matches(apk) && (network == null || network.isActiveNetworkMetered())) {
                    ui.post(() -> finish(update, true));
                    return;
                }
                prepare(update);
            } catch (Exception error) { failed(false); }
        });
    }

    private void prepare(UpdateArtifact update) throws Exception {
        File dir = apk.getParentFile();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("No update directory");
        if (!update.matches(apk)) {
            File part = File.createTempFile("download", ".part", dir);
            try {
                update.download(part);
                verify(update, part);
                if (!part.renameTo(apk)) throw new IOException("Cannot cache update");
            } finally { part.delete(); }
        } else verify(update, apk);
        ui.post(() -> finish(update, false));
    }

    @SuppressWarnings("deprecation")
    private static int flags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signers(PackageInfo pkg) {
        return Build.VERSION.SDK_INT >= 28 ? pkg.signingInfo.getApkContentsSigners() : pkg.signatures;
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo pkg) {
        return Build.VERSION.SDK_INT >= 28 ? pkg.getLongVersionCode() : pkg.versionCode;
    }

    private PackageInfo installed() throws PackageManager.NameNotFoundException {
        return activity.getPackageManager().getPackageInfo(activity.getPackageName(), flags());
    }

    private void verify(UpdateArtifact update, File file) throws Exception {
        if (!update.matches(file)) throw new IOException("Bad digest");
        PackageInfo current = installed();
        PackageInfo next = activity.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), flags());
        if (next == null || !current.packageName.equals(next.packageName)
                || versionCode(next) != update.build || update.build <= versionCode(current)
                || !update.version.equals(next.versionName) || signers(current).length != 1
                || signers(next).length != 1 || !signers(current)[0].equals(signers(next)[0])) {
            throw new IOException("Invalid APK identity");
        }
    }

    private void failed(boolean notify) {
        ui.post(() -> {
            if (closed) return;
            busy = false;
            schedule(RETRY);
            if (notify && active) Toast.makeText(activity, R.string.update_failed, Toast.LENGTH_LONG).show();
        });
    }

    private void finish(UpdateArtifact update, boolean metered) {
        if (closed) return;
        busy = false;
        if (update == null) { schedule(PERIOD); return; }
        if (!active || !activity.hasWindowFocus() || activity.isFinishing()) { schedule(60000L); return; }
        candidate = update;
        schedule(PERIOD);
        boolean permission = !activity.getPackageManager().canRequestPackageInstalls();
        String message = metered ? activity.getString(R.string.update_metered, (update.size + 1048575) / 1048576)
                : activity.getString(permission ? R.string.update_permission : R.string.update_save);
        dialog = new AlertDialog.Builder(activity)
                .setTitle(metered ? "Bazaar " + update.version : activity.getString(R.string.update_ready, update.version))
                .setMessage(message)
                .setNegativeButton(R.string.update_later, null)
                .setPositiveButton(metered ? R.string.update_download :
                        permission ? R.string.update_settings : R.string.update_install, (d, which) -> {
                    if (metered) {
                        Toast.makeText(activity, R.string.update_downloading, Toast.LENGTH_SHORT).show();
                        busy = true;
                        worker.execute(() -> {
                            try { prepare(update); } catch (Exception e) { failed(true); }
                        });
                    } else if (permission) {
                        try {
                            prefs.edit().putLong("returnUntil", System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(10))
                                    .putString("version", update.version).putInt("build", update.build)
                                    .putInt("size", update.size).putString("hash", update.digest).apply();
                            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + activity.getPackageName())));
                        } catch (RuntimeException e) { prefs.edit().remove("returnUntil").apply(); failed(true); }
                    } else launch();
                }).show();
    }

    private void launch() {
        if (candidate == null || busy) return;
        busy = true;
        worker.execute(() -> {
            try {
                verify(candidate, apk);
                ui.post(() -> {
                    busy = false;
                    if (!active || closed || activity.isFinishing()) return;
                    try {
                        Uri content = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apk);
                        Intent install = new Intent(Intent.ACTION_VIEW)
                                .setDataAndType(content, "application/vnd.android.package-archive")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        activity.startActivity(install);
                    } catch (RuntimeException e) { failed(true); }
                });
            } catch (Exception e) { failed(true); }
        });
    }
}
