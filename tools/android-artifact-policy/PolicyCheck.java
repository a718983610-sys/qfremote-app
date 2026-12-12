import qfremote.build.AppArtifactPolicy;
public class PolicyCheck {
  static int count;
  static void eq(boolean expected, boolean actual) {
    if(expected != actual) throw new AssertionError("case " + (count+1));
    count++;
  }
  public static void main(String[] args) {
    for (boolean credentials: new boolean[]{false,true})
      for (String type: new String[]{"debug","unsigned","release","profile","other"})
        for (String signing: new String[]{null,"debug","release","other"})
          for(boolean dbg:new boolean[]{false,true})
            for(boolean flavored:new boolean[]{false,true})
              for(boolean canonical:new boolean[]{false,true}) {
                String name = canonical ? type : ("alt"+type);
                boolean expected = canonical && !flavored &&
                  (("debug".equals(type) && dbg && "debug".equals(signing)) ||
                   ("unsigned".equals(type) && !dbg && signing==null) ||
                   ("release".equals(type) && !dbg && "release".equals(signing) && credentials));
                eq(expected,AppArtifactPolicy.enabled(name,type,flavored,dbg,signing,credentials));
              }
    for(String n:new String[]{"assemble","bundle","build","publish"}) eq(true,AppArtifactPolicy.aggregate(n));
    for(String n:new String[]{"assembleDebug","assembleUnsigned","help"}) eq(false,AppArtifactPolicy.aggregate(n));
    System.out.println(count + " policy assertions passed");
  }
}
