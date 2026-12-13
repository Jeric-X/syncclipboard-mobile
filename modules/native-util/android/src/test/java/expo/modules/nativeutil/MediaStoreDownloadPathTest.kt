package expo.modules.nativeutil

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MediaStoreDownloadPathTest {
    private val storage = "com.android.externalstorage.documents"
    private val downloads = "com.android.providers.downloads.documents"

    @Test fun preservesSelectedDirectoryAndNestedArchivePath() {
        val selected = "primary:Download/Work"
        assertEquals("Download/Work/", mediaStoreDownloadPath(storage, selected, ""))
        assertEquals("Download/Work/Reports/", mediaStoreDownloadPath(storage, selected, "Reports/"))
        assertEquals("Download/工作 文件/2026/", mediaStoreDownloadPath(downloads, "downloads/工作 文件/2026/", ""))
    }

    @Test fun keepsDownloadsRootAndAddsPrefixOnlyOnce() {
        assertEquals("Download/", mediaStoreDownloadPath(storage, "primary:Download", ""))
        assertEquals("Download/", mediaStoreDownloadPath(downloads, "downloads", ""))
        assertEquals("Download/Sub/", mediaStoreDownloadPath(storage, "primary:download/", "Sub/"))
    }

    @Test fun rejectsUnrelatedProvidersAndMismatchedIds() {
        assertNull(mediaStoreDownloadPath("example.documents", "downloads/Work", ""))
        assertNull(mediaStoreDownloadPath(null, "primary:Download", ""))
        assertNull(mediaStoreDownloadPath(downloads, "primary:Download", ""))
        assertNull(mediaStoreDownloadPath(storage, "downloads", ""))
    }

    @Test fun rejectsOtherLocationsAndTraversal() {
        assertNull(mediaStoreDownloadPath(storage, "primary:DownloadBackup", ""))
        assertNull(mediaStoreDownloadPath(storage, "1234:Download/Work", ""))
        assertNull(mediaStoreDownloadPath(storage, "primary:Download/../Other", ""))
        assertNull(mediaStoreDownloadPath(downloads, "downloads/Work", "../"))
    }
}
