package kg.bazaar.app;

import android.content.pm.PackageInfo;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private DirectUpdates updates;

    @Override
    public void onResume() {
        super.onResume();
        if (updates != null) updates.resume();
    }

    @Override
    public void onPause() {
        if (updates != null) updates.pause();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (updates != null) updates.close();
        super.onDestroy();
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0
                && "https://www.bazaar.kg/dashboard".equals(getBridge().getConfig().getServerUrl())) {
            updates = new DirectUpdates(this);
        }
        // Capacitor SystemBars already adjusts Android 15+ and passes the safe
        // area through to viewport-fit=cover in WebView 140 and later.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) return;
        PackageInfo engine = WebView.getCurrentWebViewPackage();
        if (engine != null && engine.versionName != null) {
            String major = engine.versionName.split("\\.", 2)[0];
            if (major.matches("[0-9]{1,5}") && Integer.parseInt(major) >= 140) return;
        }

        // Older WebViews report zero CSS safe area under an overlay. Only
        // reserve the part of the window still occluded after system resize.
        // Leave the Capacitor keyboard and system-bar listeners installed.
        View content = findViewById(android.R.id.content);
        Rect visible = new Rect();
        int[] location = new int[2];
        content.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            content.getWindowVisibleDisplayFrame(visible);
            if (visible.isEmpty()) return;
            content.getLocationOnScreen(location);
            int left = Math.max(0, visible.left - location[0]);
            int top = Math.max(0, visible.top - location[1]);
            int right = Math.max(0, location[0] + content.getWidth() - visible.right);
            int bottom = Math.max(0, location[1] + content.getHeight() - visible.bottom);
            if (left != content.getPaddingLeft() || top != content.getPaddingTop()
                    || right != content.getPaddingRight() || bottom != content.getPaddingBottom()) {
                content.setPadding(left, top, right, bottom);
            }
        });
    }
}
