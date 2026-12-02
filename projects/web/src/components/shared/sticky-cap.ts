/**
 * Classes for a layer pinned under the shell's header: the page's ground
 * painted over everything above it, up past the top of the window.
 *
 * The header is see-through (orz's banner), so the text a page scrolls past
 * a pinned title bar or toolbar would otherwise show through the header's
 * lower edge, and read as a gap between the two (T-904). Drawn as the layer's
 * `::after`, because the layer is positioned already (sticky), and is a
 * toolbar whose children the toolbar lays out itself; neither orz's
 * `Toolbar` nor its `Pane` draws an `::after` of its own. As wide as the
 * layer, and under the header, which stands higher.
 */
export const STICKY_CAP =
  "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-full after:h-screen after:bg-background after:content-['']";
