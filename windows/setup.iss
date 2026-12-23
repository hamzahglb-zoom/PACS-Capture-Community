[Setup]
AppId=PACSCaptureCommunity.Windows
AppName=PACS Capture Community
AppVersion=0.2.0
AppPublisher=PACS Capture Community contributors
AppPublisherURL=https://github.com/hamzahglb-zoom/PACS-Capture-Community
VersionInfoVersion=0.2.0.0
DefaultDirName={localappdata}\Programs\PACS Capture Community
DefaultGroupName=PACS Capture Community
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableWelcomePage=yes
UninstallDisplayIcon={app}\Chrome Setup.exe
OutputDir=..\output
OutputBaseFilename=PACS-Capture-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
[Files]
Source: "..\dist\PACS-Host\*"; DestDir: "{app}\host"; Flags: ignoreversion recursesubdirs
Source: "..\dist\extension\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs
Source: "..\dist\Chrome Setup.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\org.pacscapture.community.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\notices\*"; DestDir: "{app}\notices"; Flags: ignoreversion recursesubdirs
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\SECURITY.md"; DestDir: "{app}"; Flags: ignoreversion
[Registry]
Root: HKCU; Subkey: "Software\Google\Chrome\NativeMessagingHosts\org.pacscapture.community"; ValueType: string; ValueName: ""; ValueData: "{app}\org.pacscapture.community.json"; Flags: uninsdeletevalue uninsdeletekeyifempty
[Icons]
Name: "{group}\PACS Capture - Chrome Setup"; Filename: "{app}\Chrome Setup.exe"
Name: "{group}\PACS Capture - Synthetic Demo"; Filename: "{app}\host\PACS-Host.exe"; Parameters: "--demo"
[Run]
Filename: "{app}\Chrome Setup.exe"; Description: "Show the one-time Chrome setup steps"; Flags: nowait postinstall skipifsilent
[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  Status: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    if (not Exec(ExpandConstant('{app}\host\PACS-Host.exe'), '--self-test', '', SW_HIDE, ewWaitUntilTerminated, Status)) or (Status <> 0) then
      RaiseException('The PACS Capture host failed its connection check. Close Chrome and run the installer again.');
  end;
end;
