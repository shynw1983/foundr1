package jp.foundr1.store;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowLegacyCanvas;
import org.robolectric.shadows.ShadowPaint;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, shadows = {KitchenTicketOptionEmphasisTest.RecordingCanvas.class, KitchenTicketOptionEmphasisTest.LayoutPaint.class})
@GraphicsMode(GraphicsMode.Mode.LEGACY)
public class KitchenTicketOptionEmphasisTest {
    private static final String STANDARD_SOUP = "スープ：旨味麻辣湯スープ";
    private static final String CHANGED_SOUP = "スープ変更：濃厚トマトスープ";
    private static final String NOODLE = "麺：板春雨50g";
    private static final String TOPPING = "追加：牛筋約50g";
    private static final String SINGLE_OPTION = "追加：豚軟骨(約50g)";

    static class DrawnText {
        final String value;
        final float x;
        final float baseline;
        final float width;
        final float size;
        final boolean bold;

        DrawnText(String value, float x, float baseline, Paint paint) {
            this.value = value.trim();
            this.x = x;
            this.baseline = baseline;
            this.width = paint.measureText(value);
            this.size = paint.getTextSize();
            this.bold = (paint.getTypeface().getStyle() & Typeface.BOLD) != 0;
        }

        float rightEdge() {
            return x + width;
        }
    }

    @Implements(Paint.class)
    public static class LayoutPaint extends ShadowPaint {
        @Implementation
        @Override
        protected float measureText(String value) {
            // Legacy graphics assigns every character one pixel regardless of font size.
            float widthInEm = 0;
            for (int character : value.codePoints().toArray()) {
                widthInEm += character <= 0x7f ? .55f : 1;
            }
            return widthInEm * getTextSize();
        }
    }

    @Implements(Canvas.class)
    public static class RecordingCanvas extends ShadowLegacyCanvas {
        static final List<DrawnText> text = new ArrayList<>();

        @Implementation
        protected void drawText(String value, float x, float y, Paint paint) {
            text.add(new DrawnText(value, x, y, paint));
            super.drawText(value, x, y, paint);
        }
    }

    private void render(String paper, boolean showOptions, JSONArray options, JSONArray rows) throws Exception {
        JSONObject item = new JSONObject().put("name", "麻辣湯").put("quantity", 1).put("options", options);
        if (rows != null) item.put("optionRows", rows);
        JSONObject order = new JSONObject().put("items", new JSONArray().put(item));
        JSONObject template = new JSONObject().put("blockOrder", new JSONArray().put("items")).put("showOptions", showOptions);
        JSONObject payload = new JSONObject().put("jobType", "kitchen").put("order", order).put("kitchenTicketTemplate", template);
        Constructor<Foundr1PrinterBridge> constructor = Foundr1PrinterBridge.class.getDeclaredConstructor();
        constructor.setAccessible(true);
        Method method = Foundr1PrinterBridge.class.getDeclaredMethod("createReceiptBitmap", JSONObject.class, String.class);
        method.setAccessible(true);
        RecordingCanvas.text.clear();
        ((Bitmap) method.invoke(constructor.newInstance(), payload, paper)).recycle();
    }

    private static DrawnText drawn(String value) {
        return RecordingCanvas.text.stream().filter(row -> row.value.equals(value)).findFirst().orElseThrow(
            () -> new AssertionError("Missing printed row: " + value)
        );
    }

    private static JSONObject normal(String text) throws Exception {
        return new JSONObject().put("text", text);
    }

    @Test public void highlightsOnlyChangedSoupAndMultipleQuantitiesAtBothWidths() throws Exception {
        for (String paper : new String[]{"58mm", "80mm"}) {
            render(paper, true, new JSONArray().put("250g").put("■ " + CHANGED_SOUP).put(NOODLE + " ×2").put(TOPPING + " ×3").put(SINGLE_OPTION),
                new JSONArray().put(normal("250g")).put(normal(CHANGED_SOUP).put("emphasis", "soup"))
                    .put(normal(NOODLE).put("quantity", 2)).put(normal(TOPPING).put("quantity", 3)).put(normal(SINGLE_OPTION)));
            float expectedRight = paper.equals("58mm") ? 366f : 558f;
            DrawnText qtyTwo = drawn("×2");
            DrawnText qtyThree = drawn("×3");
            assertTrue(drawn("■ " + CHANGED_SOUP).bold);
            assertFalse(drawn("250g").bold);
            assertFalse(drawn(SINGLE_OPTION).bold);
            assertFalse(drawn(NOODLE).bold);
            assertTrue(qtyTwo.bold && qtyThree.bold);
            assertTrue(qtyTwo.size > drawn(NOODLE).size && qtyThree.size > drawn(TOPPING).size);
            assertEquals(expectedRight, qtyTwo.rightEdge(), 0.1f);
            assertEquals(expectedRight, qtyThree.rightEdge(), 0.1f);
            assertEquals(drawn(NOODLE).baseline, qtyTwo.baseline, 0.1f);
            assertEquals(drawn(TOPPING).baseline, qtyThree.baseline, 0.1f);
        }
    }

    @Test public void longOptionWrapsWithoutMovingTheCountFromTheFirstLine() throws Exception {
        String longName = "麺：もちもち食感の幅広板春雨をたっぷり追加する場合の長い商品名（追加分） 50g";
        render("58mm", true, new JSONArray().put(longName + " ×12"), new JSONArray().put(normal(longName).put("quantity", 12)));
        DrawnText count = drawn("×12");
        DrawnText start = RecordingCanvas.text.stream().filter(row -> row.value.startsWith("麺：")).findFirst().get();
        DrawnText end = RecordingCanvas.text.get(RecordingCanvas.text.size() - 1);
        assertEquals(start.baseline, count.baseline, 0.1f);
        assertTrue(start.rightEdge() + 14 <= count.x + 0.1f);
        assertEquals(366f, count.rightEdge(), 0.1f);
        assertTrue(end.baseline > count.baseline);
        assertTrue(end.value.endsWith("50g"));
        assertEquals(1, RecordingCanvas.text.stream().filter(row -> row.value.equals("×12")).count());
    }

    @Test public void standardAndLegacyOptionsKeepTheirTextAndCanBeHidden() throws Exception {
        JSONArray options = new JSONArray().put(STANDARD_SOUP).put(NOODLE + " x2");
        render("80mm", true, options, null);
        assertFalse(drawn(STANDARD_SOUP).bold);
        assertFalse(drawn(NOODLE + " x2").bold);
        render("80mm", true, options, new JSONArray().put(normal("malformed incomplete row")));
        assertFalse(drawn(STANDARD_SOUP).bold);
        assertFalse(drawn(NOODLE + " x2").bold);
        render("80mm", true, options, new JSONArray().put(normal(STANDARD_SOUP)).put(normal(NOODLE).put("quantity", 2)));
        assertFalse(drawn(STANDARD_SOUP).bold);
        assertTrue(drawn("×2").bold);
        render("80mm", false, options, new JSONArray().put(normal(STANDARD_SOUP)).put(normal(NOODLE).put("quantity", 2)));
        assertFalse(RecordingCanvas.text.stream().anyMatch(row -> row.value.equals(STANDARD_SOUP) || row.value.equals("×2")));
    }
}
