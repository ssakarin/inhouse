package kr.clinic.fixedbed;
import java.net.URI;
final class BoardAddress {
  static String normalize(String raw) {
    try {
      String s=raw.trim();
      URI uri=new URI(s.contains("://")?s:"http://"+s);
      String scheme=uri.getScheme();
      if(!"http".equals(scheme) && !"https".equals(scheme))return null;
      if(uri.getUserInfo()!=null || uri.getHost()==null)return null;
      String[] parts=uri.getHost().split("[.]");
      if(parts.length!=4)return null;
      for(String part:parts)if(!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part)>255)return null;
      int a=Integer.parseInt(parts[0]),b=Integer.parseInt(parts[1]);
      if(!(a==10 || (a==172 && b>=16 && b<=31) || (a==192 && b==168)))return null;
      int port=uri.getPort();
      if(port==-1)port=scheme.equals("https")?443:8787;
      if(port<1 || port>65535)return null;
      return scheme+"://"+uri.getHost()+((scheme.equals("https")?443:80)==port?"":":"+port);
    }catch(Exception bad){return null;}
  }
}
