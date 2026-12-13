package expo.modules.nativeutil

import org.junit.Assert.assertEquals
import org.junit.Test

class UnzipProgressTest {
    @Test fun emptyGroupHasNoPercentage() {
        assertEquals(-1.0, FileArchive.unzipProgress(0, 0), 0.0)
    }

    @Test fun unknownSizeHasNoPercentageEvenAfterReadingData() {
        assertEquals(-1.0, FileArchive.unzipProgress(256, -1), 0.0)
    }

    @Test fun knownSizeReportsFractionUpToOne() {
        assertEquals(0.0, FileArchive.unzipProgress(0, 100), 0.0)
        assertEquals(0.25, FileArchive.unzipProgress(25, 100), 0.0)
        assertEquals(1.0, FileArchive.unzipProgress(100, 100), 0.0)
        assertEquals(1.0, FileArchive.unzipProgress(101, 100), 0.0)
    }
}
