package com.facebook.react.common.assets

import android.content.res.AssetManager
import android.graphics.Typeface

/** Gives the platform fonts. The real class also loads the custom fonts of the app. */
class ReactFontManager private constructor() {
  @Suppress("UNUSED_PARAMETER")
  fun getTypeface(fontFamilyName: String, style: Int, assetManager: AssetManager): Typeface =
    Typeface.create(fontFamilyName, style)

  companion object {
    private val instance = ReactFontManager()

    @JvmStatic
    fun getInstance(): ReactFontManager = instance
  }
}
