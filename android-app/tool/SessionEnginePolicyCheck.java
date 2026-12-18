import java.nio.charset.StandardCharsets;
import java.util.Base64;
import qfremote.build.SessionEnginePolicy;

public final class SessionEnginePolicyCheck {
    private static int checked;
    private static String encode(String s) {
        return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }
    private static void verify(boolean expected, String value) {
        if (SessionEnginePolicy.permitsPackaging(value) != expected)
            throw new AssertionError("Session policy case " + (checked + 1));
        ++checked;
    }
    public static void main(String[] args) {
        String prefix = "QFR_SESSION_ENGINE=";
        String legacy = encode(prefix + "qfr.legacy.mesh.v1");
        String core = encode(prefix + "qfr.product-session.v1");
        String other = encode("FLUTTER_VERSION=3.47.8");
        verify(true, legacy);
        verify(true, other + "," + legacy);
        verify(true, legacy + "," + encode("JSON=a=b"));
        verify(false, null);
        verify(false, "");
        verify(false, other);
        verify(false, core);
        verify(false, encode(prefix));
        verify(false, encode(prefix + "qfr.legacy.mesh.v1 "));
        verify(false, encode(prefix + "QFR.LEGACY.MESH.V1"));
        verify(false, encode("OTHER=" + prefix + "qfr.legacy.mesh.v1"));
        verify(false, legacy + "," + core);
        verify(false, core + "," + legacy);
        verify(false, legacy + "," + legacy);
        verify(false, legacy + ",");
        verify(false, "!!," + legacy);
        verify(false, encode("QFR_SESSION_ENGINE") + "," + legacy);
        verify(false, encode(prefix + "qfr.legacy.mesh.v1" + (char) 0));
        verify(false, "////," + legacy);
        System.out.println("session-engine-policy: " + checked + " checks passed");
    }
}
