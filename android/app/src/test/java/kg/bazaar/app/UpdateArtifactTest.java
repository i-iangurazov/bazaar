package kg.bazaar.app;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import org.junit.Test;

public class UpdateArtifactTest {
    private static final String HASH = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    @Test public void pinsReleaseHostAndPackageName() throws Exception {
        UpdateArtifact update = new UpdateArtifact("1.0.2", 7, 3, HASH);
        assertEquals("https://github.com/i-iangurazov/bazaar/releases/download/bazaar-apps-1.0.2/Bazaar-1.0.2-7.apk", update.url());
        assertThrows(IOException.class, () -> new UpdateArtifact("../other", 7, 3, HASH));
        assertThrows(IOException.class, () -> new UpdateArtifact("1.0.2", 0, 3, HASH));
        assertThrows(IOException.class, () -> new UpdateArtifact("1.0.2", 7, 0, HASH));
        assertThrows(IOException.class, () -> new UpdateArtifact("1.0.2", 7, Integer.MAX_VALUE, HASH));
        assertThrows(IOException.class, () -> new UpdateArtifact("1.0.2", 7, 3, "abc"));
    }

    @Test public void rejectsIncompleteAndCorruptCache() throws Exception {
        File file = File.createTempFile("update", ".apk");
        try {
            UpdateArtifact update = new UpdateArtifact("1.0.2", 7, 3, HASH);
            for (String value : new String[]{"", "ab", "abc", "abd"}) {
                Files.write(file.toPath(), value.getBytes("UTF-8"));
                assertEquals(value.equals("abc"), update.matches(file));
            }
        } finally { file.delete(); }
    }

    @Test public void boundsStreamEvenWhenLengthHeaderLies() throws Exception {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        assertThrows(IOException.class, () -> UpdateArtifact.copy(new ByteArrayInputStream(new byte[500]), output, 10));
        assertEquals(0, output.size());
        assertEquals(10, UpdateArtifact.copy(new ByteArrayInputStream(new byte[10]), output, 10));
    }
}
