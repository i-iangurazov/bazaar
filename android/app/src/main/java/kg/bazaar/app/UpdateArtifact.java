package kg.bazaar.app;

import java.io.*;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import javax.net.ssl.HttpsURLConnection;

final class UpdateArtifact {
    static final String FEED = "https://www.bazaar.kg/updates/android.json";
    private static final String RELEASES = "https://github.com/i-iangurazov/bazaar/releases/download/bazaar-apps-";
    final String version, digest;
    final int build, size;

    UpdateArtifact(String version, int build, int size, String digest) throws IOException {
        if (!version.matches("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}") || build <= 0
                || size < 1 || size > 256 * 1024 * 1024 || !digest.matches("[0-9a-f]{64}")) {
            throw new IOException("Invalid update");
        }
        this.version = version;
        this.digest = digest;
        this.build = build;
        this.size = size;
    }

    String url() {
        return RELEASES + version + "/Bazaar-" + version + "-" + build + ".apk";
    }

    private static HttpsURLConnection connect(URL url) throws IOException {
        HttpsURLConnection c = (HttpsURLConnection) url.openConnection();
        c.setConnectTimeout(12000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setRequestProperty("Accept-Encoding", "identity");
        return c;
    }

    static String metadata() throws IOException {
        HttpsURLConnection c = connect(new URL(FEED));
        try {
            if (c.getResponseCode() != 200) throw new IOException("Feed unavailable");
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream data = new ByteArrayOutputStream();
                copy(in, data, 8192);
                return data.toString("UTF-8");
            }
        } finally {
            c.disconnect();
        }
    }

    static int copy(InputStream in, OutputStream out, int limit) throws IOException {
        byte[] buffer = new byte[32768];
        int count, total = 0;
        while ((count = in.read(buffer)) != -1) {
            if (Thread.currentThread().isInterrupted() || count > limit - total)
                throw new IOException("Download interrupted or oversized");
            total += count;
            out.write(buffer, 0, count);
        }
        return total;
    }

    void download(File file) throws IOException {
        HttpsURLConnection c = connect(new URL(url()));
        try {
            int status = c.getResponseCode();
            if (status == 302 || status == 307) {
                URL next = new URL(c.getHeaderField("Location"));
                if (!"https".equals(next.getProtocol()) || next.getUserInfo() != null
                        || next.getPort() != -1 || !"release-assets.githubusercontent.com".equals(next.getHost()))
                    throw new IOException("Unexpected release host");
                c.disconnect();
                c = connect(next);
            }
            if (c.getResponseCode() != 200 || c.getContentLengthLong() != size)
                throw new IOException("Invalid release size");
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                if (copy(in, out, size) != size) throw new IOException("Incomplete download");
            }
        } finally {
            c.disconnect();
        }
    }

    boolean matches(File file) throws Exception {
        if (!file.isFile() || file.length() != size) return false;
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] b = new byte[32768];
            int n;
            while ((n = in.read(b)) != -1) hash.update(b, 0, n);
        }
        StringBuilder result = new StringBuilder();
        for (byte b : hash.digest()) result.append(String.format(Locale.ROOT, "%02x", b));
        return digest.equals(result.toString());
    }
}
