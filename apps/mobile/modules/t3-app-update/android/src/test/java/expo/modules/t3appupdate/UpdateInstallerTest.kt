package expo.modules.t3appupdate

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.Signature
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private val OLD_KEY = Signature("0a")
private val NEW_KEY = Signature("0b")
private val OTHER_KEY = Signature("0c")

private fun signers(vararg current: Signature, past: List<Signature> = emptyList()) =
  Signers(current.toSet(), current.toSet() + past)

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 26, 33, 36], manifest = Config.NONE)
class UpdateInstallerTest {
  private val context: Application = RuntimeEnvironment.getApplication()
  private val installer = context.packageManager.packageInstaller
  private val content = "the new app".toByteArray()
  private val hash = copyWithHash(content.inputStream(), java.io.ByteArrayOutputStream(), content.size.toLong())
  private val file = File(context.cacheDir, "update.apk")

  @Suppress("DEPRECATION")
  private fun info(name: String = context.packageName, code: Int = 44_006, key: Signature = OLD_KEY) =
    PackageInfo().apply {
      packageName = name
      versionCode = code
      signatures = arrayOf(key)
    }

  private fun archive(info: PackageInfo?) {
    shadowOf(context.packageManager).setPackageArchiveInfo(file.path, info)
  }

  @Before
  fun setUp() {
    shadowOf(context.packageManager).installPackage(info())
    file.writeBytes(content)
  }

  @After
  fun tearDown() = UpdateInstaller.abandon(context)

  private fun fault(sha256: String = hash): String {
    val error = assertThrows(UpdateException::class.java) {
      UpdateInstaller.prepare(context, file, sha256)
    }
    // The installer of Android opens only from a commit, and a commit needs a checked session.
    assertThrows(UpdateException::class.java) { UpdateInstaller.commit(context) }
    assertTrue(installer.mySessions.isEmpty())
    assertFalse(file.exists())
    return error.reason
  }

  @Test
  fun aFileWithAnotherHashNeverReachesTheInstaller() {
    archive(info(code = 45_000))
    assertEquals("hash", fault("0".repeat(64)))
  }

  @Test
  fun anotherPackageNeverReachesTheInstaller() {
    archive(info(name = "com.example.other", code = 45_000))
    assertEquals("package", fault())
  }

  @Test
  fun anotherCertificateNeverReachesTheInstaller() {
    archive(info(code = 45_000, key = OTHER_KEY))
    assertEquals("certificate", fault())
  }

  @Test
  fun aLowerVersionCodeNeverReachesTheInstaller() {
    archive(info(code = 44_005))
    assertEquals("version", fault())
  }

  @Test
  fun theSameVersionCodeNeverReachesTheInstaller() {
    archive(info(code = 44_006))
    assertEquals("version", fault())
  }

  @Test
  fun aFileThatIsNoAppNeverReachesTheInstaller() {
    archive(null)
    assertEquals("unreadable", fault())
  }

  @Test
  fun aGoodFileReachesTheInstallerOnceAndGivesItsResult() {
    archive(info(code = 45_000))
    UpdateInstaller.prepare(context, file, hash)
    val session = installer.mySessions.single().sessionId
    val result = UpdateInstaller.commit(context)
    assertThrows(UpdateException::class.java) { UpdateInstaller.commit(context) }

    val page = Intent("page")
    fun report(id: Int, status: Int) = UpdateInstaller.onResult(
      Intent()
        .putExtra(PackageInstaller.EXTRA_SESSION_ID, id)
        .putExtra(PackageInstaller.EXTRA_STATUS, status)
        .putExtra(Intent.EXTRA_INTENT, page)
    )
    report(session, PackageInstaller.STATUS_PENDING_USER_ACTION)
    val opened = mutableListOf<String?>()
    repeat(2) { UpdateInstaller.showConfirmation(context) { opened += it.action } }
    assertEquals(listOf("page"), opened)

    report(session + 1, PackageInstaller.STATUS_FAILURE_ABORTED)
    assertFalse(result.isCompleted)
    report(session, PackageInstaller.STATUS_FAILURE_BLOCKED)
    assertEquals("blocked", result.getCompleted())
    assertTrue(file.exists())
  }

  @Test
  fun aPhoneThatRefusesTheInstallerPageEndsTheSessionAsBlocked() {
    for (refusal in listOf(ActivityNotFoundException(), SecurityException())) {
      archive(info(code = 45_000))
      UpdateInstaller.prepare(context, file, hash)
      val session = installer.mySessions.single().sessionId
      val result = UpdateInstaller.commit(context)
      UpdateInstaller.onResult(
        Intent()
          .putExtra(PackageInstaller.EXTRA_SESSION_ID, session)
          .putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_PENDING_USER_ACTION)
          .putExtra(Intent.EXTRA_INTENT, Intent("page"))
      )
      UpdateInstaller.showConfirmation(context) { throw refusal }
      assertEquals("blocked", result.getCompleted())
      assertTrue(installer.mySessions.isEmpty())
      assertTrue(file.exists())
    }
  }

  @Test
  fun theNextPageOpensWhenAndroidHasNoPageForThePermission() {
    val pages = installPermissionPages(context.packageName)
    val tried = mutableListOf<Intent>()
    assertTrue(
      openFirst(pages) {
        tried += it
        if (tried.size == 1) throw ActivityNotFoundException()
        if (tried.size == 2 && pages.size > 2) throw SecurityException()
      }
    )
    assertEquals(pages, tried)
    assertFalse(openFirst(pages) { throw ActivityNotFoundException() })
  }

  @Test
  fun theResultGoesOnlyToTheReceiverOfThisApp() {
    val intent = shadowOf(UpdateInstaller.resultIntent(context, 7)).savedIntent
    assertEquals(InstallResultReceiver::class.java.name, intent.component?.className)
    assertEquals(context.packageName, intent.`package`)
  }

  @Test
  fun aNewKeyMayUpdateOnlyWithAProofOfTheOldKey() {
    val installed = signers(OLD_KEY)
    assertTrue(signers(OLD_KEY).mayUpdate(installed))
    assertTrue(signers(NEW_KEY, past = listOf(OLD_KEY)).mayUpdate(installed))
    assertFalse(signers(NEW_KEY).mayUpdate(installed))
    assertFalse(signers(OLD_KEY).mayUpdate(signers(NEW_KEY, past = listOf(OLD_KEY))))
    assertFalse(signers(OLD_KEY, OTHER_KEY).mayUpdate(installed))
    assertTrue(signers(OLD_KEY, OTHER_KEY).mayUpdate(signers(OTHER_KEY, OLD_KEY)))
    assertFalse(signers().mayUpdate(signers()))
  }
}
