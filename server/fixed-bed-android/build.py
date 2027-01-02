import pathlib, subprocess, os, sys, tempfile, zipfile
P=pathlib.Path
jdk,bt,platform,out,key=map(lambda a:P(a).resolve(),sys.argv[1:])
os.chdir(P(__file__).parent)
java=jdk/'bin/java.exe'
def run(*args):
    subprocess.run(list(map(str,args)),check=True)
if not key.exists():
    run(jdk/'bin/keytool.exe','-genkeypair','-keystore',key,'-alias','clinic','-storepass:env','BED_KEY_PASS','-keypass:env','BED_KEY_PASS','-keyalg','RSA','-keysize',3072,'-validity',10000,'-dname','CN=Clinic Fixed Bed')
with tempfile.TemporaryDirectory() as tmp:
    t=P(tmp)
    run(bt/'aapt2.exe','compile','--dir','res','-o',t/'res.zip')
    run(bt/'aapt2.exe','link','-I',platform,'--manifest','AndroidManifest.xml','-o',t/'base.apk',t/'res.zip')
    run(jdk/'bin/javac.exe','-encoding','UTF-8','--release','8','-classpath',platform,'-d',t,'BoardAddress.java','MainActivity.java')
    run(java,'-cp',bt/'lib/d8.jar','com.android.tools.r8.D8','--min-api','26','--lib',platform,'--output',t,*t.rglob('*.class'))
    with zipfile.ZipFile(t/'base.apk','a') as z:z.write(t/'classes.dex','classes.dex')
    run(bt/'zipalign.exe','-f','4',t/'base.apk',t/'aligned.apk')
    signer=[java,'-jar',bt/'lib/apksigner.jar']
    run(*signer,'sign','--v4-signing-enabled','false','--ks',key,'--ks-pass','env:BED_KEY_PASS','--out',out,t/'aligned.apk')
    run(*signer,'verify','--verbose','--print-certs',out)
    run(bt/'zipalign.exe','-c','4',out)
