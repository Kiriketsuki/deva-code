package expo.modules.t3nativecontrols

import android.content.Context
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scrim
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class T3WorkspaceNavigationModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3WorkspaceNavigation")
    View(T3WorkspaceNavigationView::class) {
      Prop("tabs") { view: T3WorkspaceNavigationView, value: List<String> -> view.tabs = value }
      Prop("tabTitles") { view: T3WorkspaceNavigationView, value: Map<String, String> ->
        view.tabTitles = value
      }
      Prop("expandedTabTitles") { view: T3WorkspaceNavigationView, value: Map<String, String> ->
        view.expandedTabTitles = value
      }
      Prop("newThreadTitle") { view: T3WorkspaceNavigationView, value: String ->
        view.newThreadTitle = value
      }
      Prop("selectedTab") { view: T3WorkspaceNavigationView, value: String ->
        view.selectedTab = value
      }
      Prop("badge") { view: T3WorkspaceNavigationView, value: Map<String, String> ->
        view.badge = value
      }
      Prop("settingsDot") { view: T3WorkspaceNavigationView, value: String ->
        view.settingsDot = value
      }
      Prop("badgeColor") { view: T3WorkspaceNavigationView, value: Int -> view.badgeColor = value }
      Prop("badgeContentColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.badgeContentColor = value
      }
      Prop("floating") { view: T3WorkspaceNavigationView, value: Boolean ->
        view.floating = value
        view.clipToPadding = !value
        view.clipChildren = !value
      }
      Prop("rail") { view: T3WorkspaceNavigationView, value: Boolean -> view.rail = value }
      Prop("dark") { view: T3WorkspaceNavigationView, value: Boolean -> view.dark = value }
      Prop("textScale") { view: T3WorkspaceNavigationView, value: Float -> view.textScale = value }
      Prop("newEnabled") { view: T3WorkspaceNavigationView, value: Boolean ->
        view.newEnabled = value
      }
      Prop("safeAreaTop") { view: T3WorkspaceNavigationView, value: Float ->
        view.safeAreaTop = value
      }
      Prop("safeAreaBottom") { view: T3WorkspaceNavigationView, value: Float ->
        view.safeAreaBottom = value
      }
      Prop("headerHeight") { view: T3WorkspaceNavigationView, value: Float ->
        view.headerHeight = value
      }
      Prop("containerColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.containerColor = value
      }
      Prop("selectedColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.selectedColor = value
      }
      Prop("indicatorColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.indicatorColor = value
      }
      Prop("unselectedColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.unselectedColor = value
      }
      Prop("actionColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.actionColor = value
      }
      Prop("actionContentColor") { view: T3WorkspaceNavigationView, value: Int ->
        view.actionContentColor = value
      }
      Events("onTabSelected", "onNewThread", "onOverlayChange")
    }
  }
}

/** One Material3 selection surface moves from below the list to its leading edge. */
class T3WorkspaceNavigationView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {
  // Compose must remeasure native children when Yoga resizes the folded window.
  override val shouldUseAndroidLayout = true

  private val onTabSelected by EventDispatcher()
  private val onNewThread by EventDispatcher()
  private val onOverlayChange by EventDispatcher()
  var tabs by mutableStateOf(listOf("threads", "pullRequests", "issues", "usage", "settings"))
  var tabTitles by mutableStateOf(emptyMap<String, String>())
  var expandedTabTitles by mutableStateOf(emptyMap<String, String>())
  var newThreadTitle by mutableStateOf("New thread")
  var selectedTab by mutableStateOf("threads")
  var rail by mutableStateOf(false)
  var floating by mutableStateOf(false)
  var dark by mutableStateOf(false)
  var textScale by mutableStateOf(1f)
  var newEnabled by mutableStateOf(false)
  var safeAreaTop by mutableStateOf(0f)
  var safeAreaBottom by mutableStateOf(0f)
  var headerHeight by mutableStateOf(56f)
  var containerColor by mutableStateOf(0)
  var selectedColor by mutableStateOf(0)
  var indicatorColor by mutableStateOf(0)
  var unselectedColor by mutableStateOf(0)
  var actionColor by mutableStateOf(0)
  var actionContentColor by mutableStateOf(0)
  var badge by mutableStateOf(emptyMap<String, String>())
  var settingsDot by mutableStateOf("")
  var badgeColor by mutableStateOf(0)
  var badgeContentColor by mutableStateOf(0)

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    // Fabric measures the replacement bar before attaching it on a fold.
    // Compose needs an attached window to obtain its lifecycle recomposer.
    if (!isAttachedToWindow) {
      setMeasuredDimension(
        MeasureSpec.getSize(widthMeasureSpec),
        MeasureSpec.getSize(heightMeasureSpec)
      )
      return
    }
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    if (isAttachedToWindow) super.onLayout(changed, left, top, right, bottom)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    requestLayout()
  }

  init {
    addView(
      ComposeView(context).apply {
        clipChildren = false
        setViewCompositionStrategy(
          ViewCompositionStrategy.DisposeOnDetachedFromWindowOrReleasedFromPool
        )
        setContent {
          MaterialTheme(colorScheme = if (dark) darkColorScheme() else lightColorScheme()) {
            if (rail) {
              rail()
            } else if (floating) {
              floatingTabs()
            } else {
              bottomBar()
            }
          }
        }
      },
      LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
  }

  @Composable
  private fun bottomBar() {
    BoxWithConstraints(Modifier.fillMaxSize()) {
      val weights = tabWeights(maxWidth - BAR_GAP - FAB_SIZE - BAR_INSET)
      NavigationBar(
        modifier = Modifier.fillMaxSize(),
        containerColor = Color(containerColor),
        tonalElevation = 0.dp,
        windowInsets = WindowInsets(0),
      ) {
        // One row for all tabs leaves out the bar's gaps between them, so large labels fit.
        Row(Modifier.weight(1f)) {
          tabs.forEachIndexed { index, tab ->
            Row(Modifier.weight(weights[index])) {
              NavigationBarItem(
                // The bar silences an icon beside a label, so the item itself says the badge.
                modifier = if (hasBadge(tab) || hasDot(tab)) {
                  Modifier.semantics { contentDescription = spokenTitle(tab, tabTitle(tab)) }
                } else {
                  Modifier
                },
                selected = selectedTab == tab,
                onClick = { onTabSelected(mapOf("tab" to tab)) },
                icon = { badged(tab) { Icon(tabIconPainter(tab), contentDescription = null) } },
                label = { Text(tabTitle(tab), fontSize = (12 * textScale).sp) },
                colors = NavigationBarItemDefaults.colors(
                  selectedIconColor = Color(selectedColor),
                  selectedTextColor = Color(selectedColor),
                  indicatorColor = Color(indicatorColor),
                  unselectedIconColor = Color(unselectedColor),
                  unselectedTextColor = Color(unselectedColor),
                ),
              )
            }
          }
        }
        newThreadBarButton()
      }
    }
  }

  /**
   * Tabs share the room equally until a label needs more. Then each tab gets width for its label.
   * When the labels need more than the room, only the longest one wraps.
   */
  @Composable
  private fun tabWeights(room: Dp): List<Float> {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val style = MaterialTheme.typography.labelMedium.copy(fontSize = (12 * textScale).sp)
    val labels = tabs.map { tab ->
      val label = measurer.measure(tabTitle(tab), style, softWrap = false, maxLines = 1)
      with(density) { label.size.width.toDp() }
    }
    if (labels.all { it <= room / tabs.size }) return labels.map { 1f }
    val widths = labels.map { maxOf(it, ITEM_HEIGHT) }
    val excess = widths.fold(0.dp) { sum, width -> sum + width } - room
    val longest = widths.indexOf(widths.max())
    return widths.mapIndexed { index, width ->
      val cut = if (index == longest) maxOf(excess, 0.dp) else 0.dp
      maxOf(width - cut, ITEM_HEIGHT).value
    }
  }

  @Composable
  private fun newThreadBarButton() {
    Surface(
      onClick = { onNewThread(emptyMap<String, Any>()) },
      enabled = newEnabled,
      shape = MaterialTheme.shapes.large,
      color = Color(actionColor),
      contentColor = Color(actionContentColor),
      modifier = Modifier
        .padding(end = BAR_INSET)
        .size(FAB_SIZE)
        .alpha(if (newEnabled) 1f else DISABLED_ALPHA)
        .semantics {
          contentDescription = newThreadTitle
          role = Role.Button
        },
    ) {
      Box(contentAlignment = Alignment.Center) {
        Icon(painterResource(R.drawable.t3_new_thread), contentDescription = null)
      }
    }
  }

  @Composable
  private fun floatingTabs() {
    Surface(
      modifier = Modifier.fillMaxSize().padding(8.dp),
      shape = CircleShape,
      color = Color(containerColor),
      shadowElevation = 6.dp,
    ) {
      Row(
        modifier = Modifier.fillMaxSize().selectableGroup(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        tabs.forEach { tab ->
          val selected = selectedTab == tab
          val tint = Color(if (selected) selectedColor else unselectedColor)
          Box(
            modifier = Modifier
              .weight(1f)
              .fillMaxHeight()
              .clip(CircleShape)
              .selectable(
                selected = selected,
                role = Role.Tab,
                onClick = { onTabSelected(mapOf("tab" to tab)) },
              )
              .semantics { contentDescription = spokenTitle(tab, expandedTabTitle(tab)) }
              .padding(4.dp)
              .background(if (selected) Color(indicatorColor) else Color.Transparent, CircleShape),
            contentAlignment = Alignment.Center,
          ) {
            badged(tab) {
              Icon(
                tabIconPainter(tab),
                contentDescription = null,
                modifier = Modifier.size((24 * textScale).dp),
                tint = tint,
              )
            }
          }
        }
      }
    }
  }

  @Composable
  private fun rail() {
    // One rail surface widens in place over the list. Material's ModalWideNavigationRail
    // instead moves its destinations into a dialog window copy, which blanks them for a few
    // frames while the window attaches and lays them out at a different height.
    var expanded by remember { mutableStateOf(false) }
    // React Native sizes this view to the rail. While the rail is open it spans the workspace,
    // and it only widens once the host has made room, so the surface is never clipped.
    var roomy by remember { mutableStateOf(false) }
    val progress by animateFloatAsState(
      targetValue = if (expanded && roomy) 1f else 0f,
      animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
    )
    val overlay = expanded || progress != 0f
    LaunchedEffect(overlay) { onOverlayChange(mapOf("overlay" to overlay)) }
    // The activity handles Back before React Native, so an open rail closes first.
    val backDispatcher = (appContext.currentActivity as? ComponentActivity)?.onBackPressedDispatcher
    DisposableEffect(backDispatcher, expanded) {
      val callback = object : OnBackPressedCallback(expanded) {
        override fun handleOnBackPressed() {
          expanded = false
        }
      }
      backDispatcher?.addCallback(callback)
      onDispose { callback.remove() }
    }
    val density = LocalDensity.current
    Box(
      Modifier.fillMaxSize().onSizeChanged {
        roomy = with(density) { it.width.toDp() } >= EXPANDED_RAIL_WIDTH
      },
    ) {
      val fraction = progress.coerceIn(0f, 1f)
      val railShape = RoundedCornerShape(topEnd = 16.dp * fraction, bottomEnd = 16.dp * fraction)
      if (fraction > 0f) {
        Scrim(
          contentDescription = "Close navigation rail",
          onClick = { expanded = false },
          alpha = { fraction },
        )
      }
      Column(
        Modifier
          .fillMaxHeight()
          .width(lerp(RAIL_WIDTH, EXPANDED_RAIL_WIDTH, progress.coerceAtLeast(0f)))
          .shadow(RAIL_SHADOW * fraction, railShape, clip = false)
          .background(Color(containerColor), railShape)
          .padding(top = safeAreaTop.dp, bottom = safeAreaBottom.dp + 12.dp)
          .selectableGroup(),
      ) {
        // As tall as the list toolbar so the menu lines up with the toolbar's actions.
        Box(
          Modifier.height(headerHeight.dp).padding(start = RAIL_INSET),
          contentAlignment = Alignment.CenterStart,
        ) {
          IconButton(
            onClick = { expanded = !expanded },
            modifier = Modifier.semantics {
              contentDescription =
                if (expanded) "Collapse navigation rail" else "Expand navigation rail"
            },
          ) {
            Icon(
              painterResource(R.drawable.t3_menu),
              contentDescription = null,
              tint = Color(unselectedColor),
            )
          }
        }
        newThreadButton(fraction) {
          expanded = false
          onNewThread(emptyMap<String, Any>())
        }
        Spacer(Modifier.weight(1f))
        tabs.forEach { tab ->
          railItem(tab, fraction) {
            expanded = false
            onTabSelected(mapOf("tab" to tab))
          }
        }
        Spacer(Modifier.weight(1f))
      }
    }
  }

  /** The collapsed FAB widens with the rail and reveals its label as it goes. */
  @Composable
  private fun newThreadButton(fraction: Float, onClick: () -> Unit) {
    Surface(
      onClick = onClick,
      enabled = newEnabled,
      shape = MaterialTheme.shapes.large,
      color = Color(actionColor),
      contentColor = Color(actionContentColor),
      shadowElevation = 3.dp,
      modifier = Modifier
        .padding(start = RAIL_INSET, top = 12.dp)
        .height(FAB_SIZE)
        .width(lerp(FAB_SIZE, EXPANDED_RAIL_WIDTH - RAIL_INSET * 2, fraction))
        .alpha(if (newEnabled) 1f else DISABLED_ALPHA)
        .semantics { contentDescription = newThreadTitle },
    ) {
      Row(
        Modifier.padding(start = (FAB_SIZE - ICON_SIZE) / 2).clipToBounds(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(painterResource(R.drawable.t3_new_thread), contentDescription = null)
        Text(
          newThreadTitle,
          Modifier.padding(start = 12.dp).alpha(labelAlpha(fraction)).clearAndSetSemantics {},
          style = MaterialTheme.typography.labelLarge,
          fontSize = (14 * textScale).sp,
          maxLines = 1,
          softWrap = false,
        )
      }
    }
  }

  /**
   * A destination whose indicator stretches from a circle around the icon into a pill around
   * the icon and label. The icon never moves, so the collapsed and expanded rails share it.
   */
  @Composable
  private fun railItem(tab: String, fraction: Float, onClick: () -> Unit) {
    val selected = selectedTab == tab
    val title = expandedTabTitle(tab)
    val tint = Color(if (selected) selectedColor else unselectedColor)
    Box(
      Modifier
        .padding(start = RAIL_INSET, bottom = 4.dp)
        .height(ITEM_HEIGHT)
        .width(lerp(ITEM_HEIGHT, EXPANDED_RAIL_WIDTH - RAIL_INSET * 2, fraction))
        .clip(CircleShape)
        .background(if (selected) Color(indicatorColor) else Color.Transparent)
        .selectable(selected = selected, role = Role.Tab, onClick = onClick)
        .semantics { contentDescription = spokenTitle(tab, title) },
    ) {
      Row(
        Modifier.fillMaxHeight().padding(start = (ITEM_HEIGHT - ICON_SIZE) / 2).clipToBounds(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        badged(tab) { Icon(tabIconPainter(tab), contentDescription = null, tint = tint) }
        Text(
          title,
          Modifier.padding(start = 12.dp).alpha(labelAlpha(fraction)).clearAndSetSemantics {},
          color = tint,
          style = MaterialTheme.typography.labelLarge,
          fontSize = (14 * textScale).sp,
          maxLines = 1,
          softWrap = false,
        )
      }
    }
  }

  private fun hasBadge(tab: String) = badge["tab"] == tab

  private fun hasDot(tab: String) = tab == "settings" && settingsDot.isNotEmpty()

  private fun spokenTitle(tab: String, title: String) = listOfNotNull(
    title,
    badge["label"].takeIf { hasBadge(tab) },
    settingsDot.takeIf { hasDot(tab) },
  ).joinToString(", ")

  /**
   * The badge lies over the icon and takes no width, so it never moves a label. Its text keeps
   * one size at every font scale, because a larger badge hides the icon. The round cells of the
   * floating tabs and the rail would cut a text, so they show a dot.
   */
  @Composable
  private fun badged(tab: String, icon: @Composable () -> Unit) {
    if (!hasBadge(tab) && !hasDot(tab)) {
      icon()
      return
    }
    BadgedBox(
      badge = {
        if (!hasBadge(tab)) {
          Badge(containerColor = Color(actionColor))
        } else if (rail || floating) {
          Badge(containerColor = Color(badgeColor))
        } else {
          Badge(
            modifier = Modifier.offset(x = BADGE_SHIFT),
            containerColor = Color(badgeColor),
            contentColor = Color(badgeContentColor),
          ) {
            Text(
              badge["text"].orEmpty(),
              Modifier.clearAndSetSemantics {},
              fontSize = with(LocalDensity.current) { BADGE_TEXT.toSp() },
              lineHeight = with(LocalDensity.current) { BADGE_LINE.toSp() },
              maxLines = 1,
              softWrap = false,
            )
          }
        }
      },
    ) {
      icon()
      // Both can be on Settings. The badge keeps its corner, and the dot takes the other one.
      if (hasBadge(tab) && hasDot(tab)) {
        Badge(
          Modifier.align(Alignment.TopStart).offset(x = -DOT_SHIFT, y = -DOT_SHIFT),
          containerColor = Color(actionColor),
        )
      }
    }
  }

  private fun tabTitle(tab: String) = tabTitles[tab] ?: when (tab) {
    "threads" -> "Chats"
    "pullRequests" -> "Pulls"
    "issues" -> "Issues"
    "workflows" -> "Workflows"
    "usage" -> "Usage"
    else -> "Settings"
  }

  private fun expandedTabTitle(tab: String) =
    expandedTabTitles[tab] ?: if (tab == "pullRequests") "Pull requests" else tabTitle(tab)

  @Composable
  private fun tabIconPainter(tab: String) = painterResource(
    when (tab) {
      "threads" -> R.drawable.t3_chats
      "pullRequests" -> R.drawable.t3_pull_requests
      "issues" -> R.drawable.t3_issues
      "workflows" -> R.drawable.t3_workflows
      "usage" -> R.drawable.t3_usage
      else -> R.drawable.t3_settings
    }
  )

  private companion object {
    // Material's 80dp compact rail, minus 8dp: still a 48dp touch target with 12dp margins.
    val RAIL_WIDTH = 72.dp
    val EXPANDED_RAIL_WIDTH = 240.dp
    val RAIL_INSET = 12.dp
    val ITEM_HEIGHT = 48.dp
    val FAB_SIZE = 48.dp
    val ICON_SIZE = 24.dp
    val RAIL_SHADOW = 6.dp

    // The space that Material's NavigationBar puts before the New thread button.
    val BAR_GAP = 8.dp
    val BAR_INSET = 8.dp
    const val DISABLED_ALPHA = 0.4f

    // Material lays a text badge over half of the icon. The shift leaves the icon readable.
    val BADGE_SHIFT = 6.dp
    val DOT_SHIFT = 3.dp
    val BADGE_TEXT = 10.dp
    val BADGE_LINE = 14.dp

    // Labels fade in over the second half of the widening, once there is room for them, and
    // fade out over the first half of the narrowing, before the surface clips them.
    fun labelAlpha(fraction: Float) = ((fraction - 0.5f) / 0.5f).coerceIn(0f, 1f)
  }
}
