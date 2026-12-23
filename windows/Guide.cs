using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using Microsoft.Win32;

class Guide : Form {
    readonly Color ink = Color.FromArgb(241,246,255);
    readonly Color mint = Color.FromArgb(99,228,202);
    readonly Color muted = Color.FromArgb(193,208,228);
    readonly string folder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "extension");
    Label state;
    Label Note(string text,int y,int height,float size,Color color,bool bold=false) {
        Label l = new Label {
            Text=text, Left=28, Top=y, Width=560, Height=height, ForeColor=color,
            Font=new Font("Segoe UI",size,bold ? FontStyle.Bold : FontStyle.Regular),
            UseMnemonic=false
        };
        Controls.Add(l);return l;
    }
    void ButtonAt(string name,int x,int y,int width,EventHandler action,bool primary=false) {
        Button b=new Button {
            Text=name,Left=x,Top=y,Width=width,Height=42,FlatStyle=FlatStyle.Flat,
            BackColor=primary?mint:Color.FromArgb(36,55,77),
            ForeColor=primary?BackColor:ink, Font=new Font("Segoe UI",10,FontStyle.Bold),
            Cursor=Cursors.Hand
        };
        b.FlatAppearance.BorderSize=0;
        b.Click+=action;Controls.Add(b);
    }
    void CopyPath(object sender,EventArgs e) {
        try {Clipboard.SetText(folder);state.Text="Folder path copied. Paste it with Ctrl+V in the folder picker.";}
        catch {state.Text="Clipboard busy. Select the folder path below and press Ctrl+C.";}
    }
    void Chrome(object sender,EventArgs e) {
        try {
            Process.Start(new ProcessStartInfo("chrome.exe","chrome://extensions/"){UseShellExecute=true});
        } catch {MessageBox.Show("Open Google Chrome and enter chrome://extensions in its address bar.");}
    }
    Guide() {
        Text="PACS Capture Community   /   Chrome setup";
        BackColor=Color.FromArgb(12,20,32);
        AutoScaleMode=AutoScaleMode.Dpi;
        AutoScaleDimensions=new SizeF(96,96);
        ClientSize=new Size(616,528); StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=false;
        Note("PACS CAPTURE    /    COMMUNITY",23,24,10,mint,true);
        Note("Connect Chrome once",53,54,23,ink,true);
        Note("1   Open chrome://extensions in Google Chrome.",121,31,12,ink,true);
        Note("2   Turn on Developer mode and click Load unpacked.",158,31,12,ink,true);
        Note("3   Paste the folder path and click Select Folder.",195,31,12,ink,true);
        ButtonAt("Copy folder path",28,245,198,CopyPath,true);
        ButtonAt("Open Chrome",238,245,163,Chrome);
        ButtonAt("Show folder",413,245,171,delegate { Process.Start("explorer.exe","\""+folder+"\""); });
        state=Note("Use Copy folder path to prepare the folder picker.",303,31,10,mint);
        Controls.Add(new TextBox {Text=folder,Left=28,Top=337,Width=556,ReadOnly=true,
            BackColor=Color.FromArgb(26,42,61),ForeColor=ink,Font=new Font("Segoe UI",10)});
        Note("In PACS Capture, open Tools > Test connection. Under Manage sites, approve only authorised viewers. Use the synthetic demo to test first.",384,64,10,muted);
        ButtonAt("Run local demo",28,462,198,delegate {
            try {Process.Start(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,@"host\PACS-Host.exe"),"--demo");}
            catch {MessageBox.Show("Cannot start the demo. Run Setup again.");}
        });
        ButtonAt("Done",457,462,127,delegate { Close(); });
    }
    [STAThread]
    static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var g=new Guide()) {
            if(args.Length==1 && args[0]=="--check") {
                if(!File.Exists(Path.Combine(g.folder,"manifest.json"))) Environment.Exit(1);
                return;
            }
            Application.Run(g);
        }
    }
}
