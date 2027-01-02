package kr.clinic.fixedbed;
import android.app.*;
import android.content.*;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.util.*;

public class MainActivity extends Activity {
  private SharedPreferences prefs;
  private WebView web;
  private final Handler timer = new Handler(Looper.getMainLooper());
  private String host, target;
  private TextView status;
  private boolean failed;
  private final Runnable retry = () -> openBoard();

  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    prefs = getSharedPreferences("station", MODE_PRIVATE);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_SECURE);
    if(prefs.contains("server")) openBoard(); else setup();
  }
  @Override public void onWindowFocusChanged(boolean focus) {
    super.onWindowFocusChanged(focus);
    if(focus) getWindow().getDecorView().setSystemUiVisibility(5894);
  }
  private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
  private void stopBoard(){
    timer.removeCallbacksAndMessages(null);
    if(web!=null){
      WebView old=web; web=null;
      ((ViewGroup)old.getParent()).removeView(old);
      old.destroy();
    }
  }
  private void setup(){
    stopBoard();
    ScrollView scroll=new ScrollView(this);
    scroll.setBackgroundColor(0xff07111f);
    scroll.setFillViewport(true);
    LinearLayout box=new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    box.setPadding(dp(28),dp(32),dp(28),dp(32));
    scroll.addView(box);
    int width=Math.min(dp(480),getResources().getDisplayMetrics().widthPixels-dp(56));
    TextView title=new TextView(this);
    title.setText("진료보드   /   고정 베드 설정");
    title.setTextSize(25); title.setTextColor(Color.WHITE);
    box.addView(title,width,-2);
    TextView hint=new TextView(this);
    hint.setText("원내 Wi-Fi에 연결하고 서버 주소와 이 기기의 위치를 선택하세요.");
    hint.setPadding(0,dp(16),0,dp(18));box.addView(hint,width,-2);
    EditText input=new EditText(this);
    input.setSingleLine();input.setHint("예) 192.168.0.10:8787");
    input.setText(prefs.getString("server",""));box.addView(input,width,-2);
    Spinner rooms=new Spinner(this);
    ArrayList<Integer> ids=new ArrayList<>();
    ArrayList<String> labels=new ArrayList<>();
    ids.add(0);labels.add("베드 선택");
    for(int i=101;i<=102;i++){ids.add(i);labels.add("원장실 "+(i-100));}
    for(int i=1;i<=15;i++)if(i!=7){ids.add(i);labels.add(i+"번 베드");}
    rooms.setAdapter(new ArrayAdapter<String>(this,android.R.layout.simple_spinner_dropdown_item,labels));
    rooms.setSelection(Math.max(0,ids.indexOf(prefs.getInt("bed",0))));
    box.addView(rooms,width,dp(70));
    Button save=new Button(this);save.setText("저장하고 열기"); save.setBackgroundColor(0xff006d82);
    box.addView(save,width,dp(54));
    save.setOnClickListener(v->{
      String base=BoardAddress.normalize(input.getText().toString());
      if(base==null){input.setError("원내 서버의 사설 IPv4 주소를 입력하세요.");return;}
      int id=ids.get(rooms.getSelectedItemPosition());
      if(id==0){toast("베드를 선택하세요.");return;}
      if(!base.equals(prefs.getString("server",""))) CookieManager.getInstance().removeAllCookies(null);
      prefs.edit().putString("server",base).putInt("bed",id).apply();
      openBoard();
    });
    setContentView(scroll);
  }
  private void toast(String s){Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
  private boolean local(Uri u){
    Uri base=Uri.parse(host);
    return base.getScheme().equals(u.getScheme()) && base.getEncodedAuthority().equals(u.getEncodedAuthority());
  }
  private void offline(WebView view){
    if(view!=web || failed)return;
    failed=true;
    status.setText("서버 연결 실패 · 5초 후 재시도\n뒤로 가기 버튼으로 설정 변경");
    status.setVisibility(View.VISIBLE);
    timer.removeCallbacks(retry);
    timer.postDelayed(retry,5000);
  }
  private void openBoard(){
    stopBoard();
    host=prefs.getString("server","");
    target=host+"/?view=bed&bed="+prefs.getInt("bed",0);
    failed=false;
    FrameLayout frame=new FrameLayout(this);
    web=new WebView(this);frame.addView(web);
    status=new TextView(this);status.setGravity(Gravity.CENTER);status.setTextSize(20);
    status.setBackgroundColor(0xff07111f);status.setText("진료보드 연결 중…");
    frame.addView(status,-1,-1);setContentView(frame);
    WebSettings s=web.getSettings();
    s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);s.setAllowContentAccess(false);
    s.setUserAgentString(s.getUserAgentString()+" ClinicFixedBed/1");
    web.setWebChromeClient(new WebChromeClient());
    web.setWebViewClient(new WebViewClient(){
      @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest req){
        Uri u=req.getUrl();
        if(view!=web || !local(u))return true;
        if("/".equals(u.getPath()) && !target.equals(u.toString())){
          view.loadUrl(target);return true;
        }
        return !"/".equals(u.getPath()) && !"/login".equals(u.getPath());
      }
      @Override public void onReceivedError(WebView view,WebResourceRequest req,WebResourceError e){
        if(req.isForMainFrame())offline(view);
      }
      @Override public void onReceivedHttpError(WebView view,WebResourceRequest req,WebResourceResponse r){
        if(req.isForMainFrame())offline(view);
      }
      @Override public void onPageFinished(WebView view,String url){
        if(view!=web || failed || !local(Uri.parse(url)))return;
        timer.removeCallbacks(retry);
        status.setVisibility(View.GONE);
        CookieManager.getInstance().flush();
      }
    });
    timer.postDelayed(retry,30000);
    web.loadUrl(target);
  }
  @Override public void onBackPressed(){
    if(web==null){if(prefs.contains("server"))openBoard();else finish();return;}
    new AlertDialog.Builder(this).setTitle("고정 베드 "+prefs.getInt("bed",0))
      .setItems(new String[]{"다시 연결","베드 설정 변경","닫기"},(d,n)->{
        if(n==0)openBoard();
        if(n==1){
          KeyguardManager k=getSystemService(KeyguardManager.class);
          Intent auth=k.createConfirmDeviceCredentialIntent("베드 설정 변경","태블릿 잠금을 확인하세요.");
          if(auth!=null)startActivityForResult(auth,10);
          else toast("설정 변경 전 태블릿에 화면 잠금 PIN을 등록하세요.");
        }
      }).show();
  }
  @Override protected void onActivityResult(int request,int result,Intent data){
    super.onActivityResult(request,result,data);
    if(request==10 && result==RESULT_OK)setup();
  }
  @Override protected void onDestroy(){stopBoard();super.onDestroy();}
}
