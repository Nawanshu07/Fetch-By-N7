[Setup]
AppId={{A380739A-A690-47EA-B288-DEA9E3E92B3D}
AppName=XDownload Manager
AppVersion=0.6.1
AppPublisher=XDownload Manager
DefaultDirName={localappdata}\Programs\XDownload Manager
DefaultGroupName=XDownload Manager
AllowNoIcons=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
MinVersion=10.0
WizardStyle=modern
DisableProgramGroupPage=yes
SetupIconFile={#Repo}\desktop\ui\assets\app-icon.ico
UninstallDisplayIcon={app}\XDownload Manager.exe
OutputDir={#Repo}\installer\dist
OutputBaseFilename=XDownload-Setup-x64
Compression=lzma2/fast
SolidCompression=yes
CreateUninstallRegKey=not IsTestMode
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: browser; Description: "Enable downloads from Chrome and Edge"; GroupDescription: "Browser capture (one-time extension setup)"; Flags: checkedonce
Name: desktopicon; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\XDownload Manager"; Filename: "{app}\XDownload Manager.exe"; Check: not IsTestMode
Name: "{group}\Set up browser capture"; Filename: "{app}\XDownload Manager.exe"; Parameters: "--browser-setup"; Tasks: browser; Check: not IsTestMode
Name: "{userdesktop}\XDownload Manager"; Filename: "{app}\XDownload Manager.exe"; Tasks: desktopicon; Check: not IsTestMode

[Registry]
Root: HKCU; Subkey: "Software\Google\Chrome\NativeMessagingHosts\com.xdownload.manager"; ValueType: string; ValueData: "{app}\com.xdownload.manager.json"; Tasks: browser; Check: not IsTestMode
Root: HKCU; Subkey: "Software\Microsoft\Edge\NativeMessagingHosts\com.xdownload.manager"; ValueType: string; ValueData: "{app}\com.xdownload.manager.json"; Tasks: browser; Check: not IsTestMode

[Run]
Filename: "{app}\XDownload Manager.exe"; Parameters: "--browser-setup"; Description: "Open XDownload and show browser setup"; Tasks: browser; Flags: postinstall nowait skipifsilent
Filename: "{app}\XDownload Manager.exe"; Description: "Open XDownload Manager"; Tasks: not browser; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\runtime\python\python.exe"; Parameters: "-B ""{app}\desktop\engine\stop_installed.py"""; Flags: runhidden waituntilterminated skipifdoesntexist

[UninstallDelete]
Type: filesandordirs; Name: "{app}\desktop\engine\__pycache__"

[Code]
function IsTestMode: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/XDOWNLOADTEST') = 0 then begin
      Result := True;
      Exit;
    end;
end;

procedure RemoveHostIfOwned(const BrowserKey: String);
var
  Key, Registered: String;
begin
  Key := BrowserKey + '\NativeMessagingHosts\com.xdownload.manager';
  if RegQueryStringValue(HKCU, Key, '', Registered) and
     (CompareText(Registered, ExpandConstant('{app}\com.xdownload.manager.json')) = 0) then begin
    RegDeleteValue(HKCU, Key, '');
    RegDeleteKeyIfEmpty(HKCU, Key);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then begin
    RemoveHostIfOwned('Software\Google\Chrome');
    RemoveHostIfOwned('Software\Microsoft\Edge');
  end;
end;
