package expo.modules.t3appupdate

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import java.io.File

/** [trusted] also holds the earlier certificates that a change of the signing key proves. */
internal data class Signers(val current: Set<Signature>, val trusted: Set<Signature>) {
  /** Android accepts an update from the same signers, or from a key that the installed key signed. */
  fun mayUpdate(installed: Signers): Boolean = when {
    installed.current.isEmpty() || current.isEmpty() -> false
    installed.current.size == 1 && current.size == 1 -> installed.current.single() in trusted
    else -> installed.current == current
  }
}

// Android 9 reads the certificates of a file only with the old flag.
@Suppress("DEPRECATION")
private val SIGNATURE_FLAGS = PackageManager.GET_SIGNATURES or
  if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else 0

internal fun signersOf(info: PackageInfo): Signers {
  val signing = if (Build.VERSION.SDK_INT >= 28) info.signingInfo else null
  if (Build.VERSION.SDK_INT >= 28 && signing != null) {
    val current = signing.apkContentsSigners.orEmpty().toSet()
    val history = if (signing.hasMultipleSigners()) null else signing.signingCertificateHistory
    return Signers(current, current + history.orEmpty())
  }
  @Suppress("DEPRECATION")
  val signatures = info.signatures.orEmpty().toSet()
  return Signers(signatures, signatures)
}

/** The reason why [archive] is no update of [installed], or null. */
internal fun archiveFault(installed: PackageInfo, archive: PackageInfo?): String? = when {
  archive == null -> "unreadable"
  archive.packageName != installed.packageName -> "package"
  !signersOf(archive).mayUpdate(signersOf(installed)) -> "certificate"
  PackageInfoCompat.getLongVersionCode(archive) <= PackageInfoCompat.getLongVersionCode(installed) ->
    "version"
  else -> null
}

internal fun requireUpdate(context: Context, file: File) {
  val packages = context.packageManager
  val installed = packages.getPackageInfo(context.packageName, SIGNATURE_FLAGS)
  archiveFault(installed, packages.getPackageArchiveInfo(file.path, SIGNATURE_FLAGS))
    ?.let { throw UpdateException(it) }
}
