# POS Android Wi-Fi Printing

Foundr1 OS sends structured print jobs from the web app to an Android WebView bridge. The Android app owns the TCP socket and ESC/POS byte conversion.

## Bridge

Expose this object to the WebView:

```ts
window.Foundr1Printer = {
  isAvailable: () => true,
  print: (payloadJson: string) => "{\"ok\":true}"
}
```

`print` receives a JSON string. Return either nothing, an object, or a JSON string:

```json
{ "ok": true }
```

or:

```json
{ "ok": false, "error": "Printer connection timeout" }
```

## Printer Connections

The first supported transport is Wi-Fi ESC/POS over TCP.

- Host: saved in POS printer settings, for example `192.168.0.33`
- Port: default `9100`
- Paper width: `80mm` or `58mm`
- Encoding: default `shift_jis`

Android should connect to `host:port`, render the payload as a bitmap, convert the bitmap into ESC/POS raster commands, write bytes, optionally cut paper, and close the socket with a short timeout. Do not print CJK text through printer code pages; Chinese-market ESC/POS devices often produce mojibake unless the whole ticket is rasterized.

Printer settings are stored per store and support multiple destinations:

- Receipt printer: used for POS receipts after checkout.
- Default kitchen printer: used for kitchen tickets when a brand does not have its own printer.
- Brand kitchen printers: optional per-brand overrides for kitchen tickets.

Older single-printer settings are treated as the receipt printer during normalization.

## Payload

The web app currently sends:

- `jobType`: `test`, `receipt`, or `kitchen`
- `printer`: connection and print behavior settings
- `storeName`
- `printedAt`
- `order`: pickup code, order type, payment, totals, tax, cash tender/change, items, and option labels

The payload version is `1`. Keep Android parsing tolerant of unknown fields so POS templates can evolve. Android should rasterize `test`, `receipt`, and `kitchen` jobs through the same bitmap path so CJK output is consistent across OS test prints, POS receipts, and kitchen tickets.

Per-bowl kitchen tickets can identify the standard soup option and the groups whose repeated choices need a larger count. Both are saved by menu ID in the kitchen ticket template under POS printing settings. The order's saved option rows respect existing group visibility. The optional `order.items[].optionRows` carries the changed-soup style and repeated quantity for Store 0.2.38 or later. The existing `options` labels retain the same information for older apps. Direct printing, relay delivery, and reprinting use the content captured for the bowl.

Kitchen jobs also include `kitchenTicketTemplate`. Its block editor uses:

- `blockOrder`: `title`, `store`, `pickup`, `orderType`, `items`, `note`, `message`, and `timestamp`.
- `blockStyles`: per-block `textSize`, `alignment`, `bold`, and `separatorBefore`.
- `customMessage`: optional fixed kitchen instruction.
- Existing `show*`, `showAmounts`, `showOptions`, and `largeText` flags remain supported.

Templates can be overridden per brand through `kitchenTicketTemplateVariants`. Both POS checkout and the Web reservation print station must resolve the brand template before calling the native bridge.

## Current Web Entry Points

- `/os/stores/devices`: save printer destinations, visually edit default or brand-specific kitchen tickets, preview 58/80mm output, and send a template-aware test print.
- `/os/pos`: save receipt template and POS settings.
- `/store/pos`: after checkout, send receipt print jobs and brand-grouped kitchen print jobs when enabled.
- Kitchen ticket copies are configured per store (1-5). The web app sends one bridge print call per copy for both POS and Web reservation kitchen tickets.


## POS Home Print Queue Visibility

`/os/pos` provides **POS の「印刷待ち・再印刷」欄を表示**, saved per store as `printer_settings.showPrintQueue`. It defaults to `true`, including existing settings without the field. Turning it off hides only the POS home print queue panel; explicit access from checkout results and checkout history remains available.

This display setting does not stop printing, delete pending-document records or print-ledger history, or change automatic printing and retry behavior. Staff can continue reviewing pending documents and explicitly reprinting from checkout history.
