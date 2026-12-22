[Setup]
AppId={{A380739A-A690-47EA-B288-DEA9E3E92B3D}
AppName=Fetch by N7
AppVersion=0.9.1
VersionInfoVersion=0.9.1.0
VersionInfoDescription=Fetch by N7 Setup
AppPublisher=N7
DefaultDirName={localappdata}\Programs\FetchN7 Download Manager
DefaultGroupName=Fetch by N7
UsePreviousGroup=no
AllowNoIcons=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
MinVersion=10.0
WizardStyle=modern
DisableProgramGroupPage=yes
DisableWelcomePage=no
SetupIconFile={#Repo}\desktop\ui\assets\app-icon.ico
UninstallDisplayIcon={app}\FetchN7 Download Manager.exe
OutputDir={#Repo}\installer\dist
OutputBaseFilename=FetchN7-Setup-x64
Compression=lzma2/fast
SolidCompression=yes
CreateUninstallRegKey=not IsTestMode
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: browser; Description: "Capture downloads from Chrome and Edge (recommended)"; GroupDescription: "Browser integration:"; Flags: checkedonce
Name: desktopicon; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

Source: "{#Stage}\FetchN7 Download Manager.exe"; DestDir: "{app}"; DestName: "XDownload Manager.exe"; Flags: ignoreversion onlyifdestfileexists

[InstallDelete]
Type: files; Name: "{app}\FetchX Download Manager.exe"
Type: files; Name: "{userprograms}\FetchX Download Manager\FetchX Download Manager.lnk"; Check: not IsTestMode
Type: files; Name: "{userprograms}\FetchX Download Manager\Set up browser capture.lnk"; Check: not IsTestMode
Type: dirifempty; Name: "{userprograms}\FetchX Download Manager"; Check: not IsTestMode
Type: files; Name: "{userdesktop}\FetchX Download Manager.lnk"; Tasks: desktopicon; Check: not IsTestMode
Type: files; Name: "{app}\desktop\engine\youtube.py"
Type: files; Name: "{app}\browser\extension\media.js"
Type: files; Name: "{app}\runtime\youtube\yt-dlp.pyz"
Type: files; Name: "{app}\runtime\youtube\yt-dlp-LICENSE.txt"
Type: files; Name: "{app}\runtime\youtube\yt-dlp-THIRD-PARTY.txt"
Type: files; Name: "{app}\runtime\youtube\qjs.exe"
Type: files; Name: "{app}\runtime\youtube\QuickJS-LICENSE.txt"
Type: files; Name: "{app}\runtime\youtube\ffmpeg.exe"
Type: files; Name: "{app}\runtime\youtube\FFmpeg-LICENSE.txt"
Type: files; Name: "{app}\runtime\youtube\FFmpeg-README.txt"
Type: dirifempty; Name: "{app}\runtime\youtube"
Type: files; Name: "{userprograms}\XDownload Manager\XDownload Manager.lnk"; Check: not IsTestMode
Type: files; Name: "{userprograms}\XDownload Manager\Set up browser capture.lnk"; Check: not IsTestMode
Type: dirifempty; Name: "{userprograms}\XDownload Manager"; Check: not IsTestMode
Type: files; Name: "{userdesktop}\XDownload Manager.lnk"; Tasks: desktopicon; Check: not IsTestMode

[Icons]
Name: "{group}\Fetch by N7"; Filename: "{app}\FetchN7 Download Manager.exe"; IconFilename: "{app}\desktop\ui\assets\app-icon.ico"; Check: not IsTestMode
Name: "{group}\Set up browser capture"; Filename: "{app}\FetchN7 Download Manager.exe"; IconFilename: "{app}\desktop\ui\assets\app-icon.ico"; Parameters: "--browser-setup"; Tasks: browser; Check: not IsTestMode
Name: "{userdesktop}\Fetch by N7"; Filename: "{app}\FetchN7 Download Manager.exe"; IconFilename: "{app}\desktop\ui\assets\app-icon.ico"; Tasks: desktopicon; Check: not IsTestMode

[Registry]
Root: HKCU; Subkey: "Software\Google\Chrome\NativeMessagingHosts\com.xdownload.manager"; ValueType: string; ValueData: "{app}\com.xdownload.manager.json"; Tasks: browser; Check: not IsTestMode
Root: HKCU; Subkey: "Software\Microsoft\Edge\NativeMessagingHosts\com.xdownload.manager"; ValueType: string; ValueData: "{app}\com.xdownload.manager.json"; Tasks: browser; Check: not IsTestMode

[Run]
Filename: "{app}\FetchN7 Download Manager.exe"; Description: "Open Fetch by N7"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\runtime\python\python.exe"; Parameters: "-B ""{app}\desktop\engine\stop_installed.py"""; Flags: runhidden waituntilterminated skipifdoesntexist

[UninstallDelete]
Type: filesandordirs; Name: "{app}\desktop\engine\__pycache__"

[Code]
var
  BrowserPage: TWizardPage;
  ExtensionPath: TNewEdit;

procedure AddBrowserText(var Top: Integer; const Caption: String; Bold: Boolean);
var
  LabelControl: TNewStaticText;
begin
  LabelControl := TNewStaticText.Create(WizardForm);
  LabelControl.Parent := BrowserPage.Surface;
  LabelControl.Top := Top;
  LabelControl.Width := BrowserPage.SurfaceWidth;
  LabelControl.AutoSize := False;
  LabelControl.WordWrap := True;
  LabelControl.Caption := Caption;
  if Bold then
    LabelControl.Font.Style := [fsBold];
  WizardForm.AdjustLabelHeight(LabelControl);
  Top := LabelControl.Top + LabelControl.Height + ScaleY(5);
end;

procedure OpenExtensions(Sender: TObject);
var
  Browser: String;
  ResultCode: Integer;
begin
  if TNewButton(Sender).Tag = 0 then
    Browser := 'chrome'
  else
    Browser := 'edge';
  if not Exec(ExpandConstant('{app}\runtime\python\python.exe'),
    ExpandConstant('-B "{app}\desktop\engine\app.py" --open-extensions ' + Browser),
    ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or
    (ResultCode <> 0) then
    MsgBox('Open your browser and enter ' + Browser + '://extensions in the address bar.', mbInformation, MB_OK);
end;

procedure CopyExtensionPath(Sender: TObject);
begin
  ExtensionPath.SelectAll;
  SendMessage(ExtensionPath.Handle, $0301, 0, 0); { WM_COPY }
end;

procedure InitializeWizard;
var
  Top, BrowserIndex: Integer;
  Button: TNewButton;
begin
  BrowserPage := CreateCustomPage(wpInfoAfter, 'Set up browser capture',
    'Load the extension once in each Chrome or Edge profile you use.');

  Top := 0;
  AddBrowserText(Top, '1. Open your browser''s Extensions page', True);
  for BrowserIndex := 0 to 1 do begin
    Button := TNewButton.Create(WizardForm);
    Button.Parent := BrowserPage.Surface;
    Button.SetBounds(ScaleX(BrowserIndex * 156), Top, ScaleX(148), ScaleY(24));
    Button.Tag := BrowserIndex;
    if BrowserIndex = 0 then
      Button.Caption := 'Open Chrome Extensions'
    else
      Button.Caption := 'Open Edge Extensions';
    Button.OnClick := @OpenExtensions;
  end;

  Top := Top + ScaleY(34);
  AddBrowserText(Top, '2. Load the Fetch by N7 extension', True);
  AddBrowserText(Top, 'Turn on Developer mode, choose Load unpacked, and paste this folder path. If Fetch by N7 is already loaded from this folder, click Reload on its card.', False);

  ExtensionPath := TNewEdit.Create(WizardForm);
  ExtensionPath.Parent := BrowserPage.Surface;
  ExtensionPath.SetBounds(0, Top, BrowserPage.SurfaceWidth - ScaleX(100), ScaleY(23));
  ExtensionPath.ReadOnly := True;

  Button := TNewButton.Create(WizardForm);
  Button.Parent := BrowserPage.Surface;
  Button.SetBounds(BrowserPage.SurfaceWidth - ScaleX(93), Top, ScaleX(93), ScaleY(24));
  Button.Caption := 'Copy folder path';
  Button.OnClick := @CopyExtensionPath;

  Top := Top + ScaleY(34);
  AddBrowserText(Top, '3. Check the connection', True);
  AddBrowserText(Top, 'Open Fetch by N7 from your browser''s Extensions menu and look for Desktop connection ready. Click Next to finish, or complete these steps later from the Start menu.', False);
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = BrowserPage.ID) and
    (WizardSilent or not WizardIsTaskSelected('browser'));
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = BrowserPage.ID then
    ExtensionPath.Text := ExpandConstant('{app}\browser\extension');
end;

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
