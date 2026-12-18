[CmdletBinding()]
param([ValidateSet('Server','Office','Test')][string]$Mode='Office',
 [string]$HostIP,[string]$OfficeIP,[string]$Folder,[string]$Database,
 [ValidateSet('Both','Codex','Claude')][string]$Target)
$ErrorActionPreference='Stop'
$utf8=[Text.UTF8Encoding]::new($false)
function New-ReportSecret {
 $bytes=New-Object byte[] 32
 [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
 return [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
}
function Write-ReportFile($name,$data){
 [IO.File]::WriteAllText((Join-Path $Folder $name),($data|ConvertTo-Json -Compress),$utf8)
}
function Test-PrivateAddress($ip){
 return ($ip -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -and ([ipaddress]$ip).ToString() -eq $ip)
}
if($Mode -eq 'Test'){
 $HostIP='127.0.0.1';$OfficeIP=$HostIP
 if(!$Folder -or !$Database){throw 'Missing test inputs'}
}else{
 $Folder=Join-Path $env:LOCALAPPDATA ('ClinicReports'+$Mode)
 [void][IO.Directory]::CreateDirectory($Folder)
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 & icacls.exe $Folder /inheritance:r /grant:r ("*"+$sid+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' | Out-Null
 if($LASTEXITCODE){throw 'Cannot protect configuration directory'}
}
if($Mode -eq 'Server'){
 if(!$Database){$Database=$env:DB_PATH}
 if(!$Database){$Database=Join-Path $PSScriptRoot '..\server\data\clinic.db'}
 $Database=(Resolve-Path -LiteralPath $Database).Path
 if(!$HostIP){$HostIP=Read-Host 'Server LAN IPv4'}
 if(!$OfficeIP){$OfficeIP=Read-Host 'Office PC LAN IPv4'}
 if(!(Test-PrivateAddress $HostIP) -or !(Test-PrivateAddress $OfficeIP) -or $HostIP -eq $OfficeIP){throw 'Use two different private IPv4 addresses'}
 if(!(Get-NetIPAddress -IPAddress $HostIP -AddressFamily IPv4 -ErrorAction SilentlyContinue)){throw 'Server IP not found on this PC'}
 if(Test-Path -LiteralPath (Join-Path $Folder 'server.json')){
   if((Read-Host 'Replace existing connection and revoke old token after restart? Type RESET') -cne 'RESET'){throw 'Cancelled'}
 }
}
if($Mode -ne 'Office'){
 $rsa=[Security.Cryptography.RSACng]::new(3072)
 $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=$HostIP",$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
 $san.AddIpAddress([ipaddress]$HostIP)
 $req.CertificateExtensions.Add($san.Build())
 $cert=$req.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-5),[DateTimeOffset]::Now.AddYears(3))
 $pem="-----BEGIN CERTIFICATE-----`n"+[Convert]::ToBase64String($cert.RawData,[Base64FormattingOptions]::InsertLineBreaks)+"`n-----END CERTIFICATE-----`n"
 $token=New-ReportSecret
 $hash=[Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::ASCII.GetBytes($token))
 $password=New-ReportSecret
 $pfx=[Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx,$password))
 Write-ReportFile 'server.json' @{host=$HostIP;client=$OfficeIP;dbPath=$Database;tokenHash=[BitConverter]::ToString($hash).Replace('-','').ToLowerInvariant();pfx=$pfx;passphrase=$password}
 Write-ReportFile 'connection.json' @{host=$HostIP;cert=$pem;token=$token}
 $cert.Dispose();$rsa.Dispose()
 if($Mode -eq 'Test'){return}
 Write-Host "Restart the clinic server. Transfer ONLY $Folder\connection.json to the office PC."
 Write-Host 'If required, allow inbound private TCP 8791 only from the office IP.'
 return
}
$source=(Read-Host 'Path to connection.json from server').Trim('"')
$pair=[IO.File]::ReadAllText($source)|ConvertFrom-Json
if(!(Test-PrivateAddress $pair.host) -or $pair.token -notmatch '^[a-f0-9]{64}$' -or !$pair.cert){throw 'Invalid connection file'}
if(!$Target){
 $selection=Read-Host 'Register Both, Claude, or Codex [Both]'
 if($selection){$Target=$selection}else{$Target='Both'}
}
$files='clinic-mcp.js','report-tools.js','remote-client.js','package.json','package-lock.json','register.ps1'
foreach($name in $files){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $Folder -Force}
& node.exe (Join-Path $Folder 'remote-client.js') $source
if($LASTEXITCODE){throw 'Check server, IPs, certificate and private firewall rule.'}
Write-ReportFile 'connection.json' @{host=$pair.host;cert=$pair.cert;token=$pair.token}
& (Join-Path $Folder 'register.ps1') -Target $Target -Remote
