package jp.foundr1.store;

import android.app.Application;
import android.graphics.Paint;
import android.graphics.Typeface;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28, application=Application.class)
public class Foundr1PrintQuantityPrefixTest {
    private final Foundr1PrinterBridge bridge = createBridge();
    private static Foundr1PrinterBridge createBridge() {
        try {
            Constructor<Foundr1PrinterBridge> constructor = Foundr1PrinterBridge.class.getDeclaredConstructor();
            constructor.setAccessible(true);
            return constructor.newInstance();
        } catch (ReflectiveOperationException error) {
            throw new AssertionError(error);
        }
    }
    private Object field(Object object, String name) throws Exception {
        Field field = object.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(object);
    }
    private List<Object> options(String rows) throws Exception {
        Method method = Foundr1PrinterBridge.class.getDeclaredMethod("addKitchenOptions", List.class, JSONObject.class, JSONObject.class, boolean.class, int.class);
        method.setAccessible(true);
        List<Object> lines = new ArrayList<>();
        method.invoke(bridge, lines, new JSONObject(rows), new JSONObject(), false, 576);
        return lines;
    }
    @Test public void newOptionCountsAreInlineBeforeNameAndLegacyCountsStayRightAligned() throws Exception {
        Object prefix = options("{\"options\":[\"Side: 2x Noodles\"],\"optionRows\":[{\"text\":\"Noodles\",\"quantityPrefix\":2,\"quantityLabelPrefix\":\"Side: \"}]}").get(0);
        assertEquals("Side: ", field(prefix, "groupLabel"));
        assertEquals("2x", field(prefix, "left"));
        assertEquals("Noodles", field(prefix, "right"));
        assertEquals(7, field(prefix, "align"));
        assertTrue(((Paint)field(prefix, "paint")).getTextSize() > ((Paint)field(prefix, "rightPaint")).getTextSize());
        Object legacy = options("{\"options\":[\"Noodles ×2\"],\"optionRows\":[{\"text\":\"Noodles\",\"quantity\":2}]}").get(0);
        assertEquals("×2",field(legacy, "right"));
        assertEquals(3,field(legacy, "align"));
    }
    @Test public void boldToppingsKeepBoldNamesWithAndWithoutAnInlineCount() throws Exception {
        Object single = options("{\"options\":[\"牛すじ\"],\"optionRows\":[{\"text\":\"牛すじ\",\"emphasis\":\"bold\"}]}").get(0);
        Paint singlePaint = (Paint) field(single, "paint");
        assertTrue((singlePaint.getTypeface().getStyle() & Typeface.BOLD) != 0);

        Object multiple = options("{\"options\":[\"2x 牛すじ\"],\"optionRows\":[{\"text\":\"牛すじ\",\"emphasis\":\"bold\",\"quantityPrefix\":2}]}").get(0);
        assertEquals("2x", field(multiple, "left"));
        assertEquals("牛すじ", field(multiple, "right"));
        assertTrue((((Paint) field(multiple, "rightPaint")).getTypeface().getStyle() & Typeface.BOLD) != 0);
    }
    @Test public void standaloneNoodlesUsesPrefixAndNormalBowlRetainsItsLabel() throws Exception {
        Method method = Foundr1PrinterBridge.class.getDeclaredMethod("addKitchenItems", List.class, JSONObject.class, JSONObject.class, JSONObject.class, Paint.class, boolean.class, boolean.class, int.class);
        method.setAccessible(true);
        List<Object> lines = new ArrayList<>();
        Paint paint = new Paint();paint.setTextSize(24);
        JSONObject order = new JSONObject("{\"items\":[{\"name\":\"Noodles\",\"quantity\":2,\"quantityAtStart\":true},{\"name\":\"Bowl\",\"quantity\":1}]}");
        method.invoke(bridge, lines, order, new JSONObject(), new JSONObject(), paint, false, false, 576);
        assertEquals("2x",field(lines.get(0), "left"));
        assertEquals("Noodles",field(lines.get(0), "right"));
        assertEquals("Bowl x1",field(lines.get(1), "left"));
    }
}
