using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Delights Vox")]
[assembly: AssemblyDescription("Local-first Burmese & English AI Voice Cloning Desktop Studio")]
[assembly: AssemblyProduct("Delights Vox")]

namespace DelightsLauncher
{
    internal enum SetupChoice
    {
        Cancel,
        FastOnline,
        FullLocalGpu
    }

    internal static class NativeWin32
    {
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
        public const int SW_RESTORE = 9;

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool SetDllDirectory(string lpPathName);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr LoadLibrary(string lpFileName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        public static void EnableHighDpi()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (!SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }

        public static void SetDarkTitleBar(IntPtr hwnd, bool dark)
        {
            if (hwnd == IntPtr.Zero) return;
            int enabled = dark ? 1 : 0;
            try
            {
                if (DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref enabled, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref enabled, sizeof(int));
                }
            }
            catch { }
        }
    }

    internal sealed class NativeExitDialog : Form
    {
        private readonly Color bgInk = Color.FromArgb(11, 13, 18);
        private readonly Color bgCard = Color.FromArgb(19, 22, 31);
        private readonly Color borderMuted = Color.FromArgb(40, 46, 63);
        private readonly Color accentViolet = Color.FromArgb(129, 140, 248);
        private readonly Color accentVioletHover = Color.FromArgb(165, 180, 252);
        private readonly Color textPrimary = Color.FromArgb(243, 244, 246);
        private readonly Color textMuted = Color.FromArgb(142, 151, 168);

        public NativeExitDialog(Icon appIcon)
        {
            Text = "Exit Delights Vox";
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            BackColor = bgInk;
            ForeColor = textPrimary;
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);
            ClientSize = new Size(420, 178);

            if (appIcon != null)
            {
                Icon = appIcon;
            }

            Label title = new Label();
            title.Text = "Exit Delights Vox?";
            title.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
            title.ForeColor = textPrimary;
            title.Location = new Point(22, 20);
            title.Size = new Size(376, 28);
            Controls.Add(title);

            Label body = new Label();
            body.Text = "The local studio server and local GPU engine will stop cleanly and release VRAM automatically.";
            body.Font = new Font("Segoe UI", 9.2f, FontStyle.Regular);
            body.ForeColor = textMuted;
            body.Location = new Point(22, 54);
            body.Size = new Size(376, 46);
            Controls.Add(body);

            Button cancelBtn = new Button();
            cancelBtn.Text = "Cancel";
            cancelBtn.FlatStyle = FlatStyle.Flat;
            cancelBtn.FlatAppearance.BorderColor = borderMuted;
            cancelBtn.FlatAppearance.BorderSize = 1;
            cancelBtn.BackColor = bgCard;
            cancelBtn.ForeColor = textPrimary;
            cancelBtn.Location = new Point(182, 120);
            cancelBtn.Size = new Size(100, 34);
            cancelBtn.Cursor = Cursors.Hand;
            cancelBtn.DialogResult = DialogResult.Cancel;
            Controls.Add(cancelBtn);

            Button exitBtn = new Button();
            exitBtn.Text = "Exit";
            exitBtn.FlatStyle = FlatStyle.Flat;
            exitBtn.FlatAppearance.BorderSize = 0;
            exitBtn.FlatAppearance.MouseOverBackColor = accentVioletHover;
            exitBtn.BackColor = accentViolet;
            exitBtn.ForeColor = Color.White;
            exitBtn.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            exitBtn.Location = new Point(292, 120);
            exitBtn.Size = new Size(106, 34);
            exitBtn.Cursor = Cursors.Hand;
            exitBtn.DialogResult = DialogResult.OK;
            Controls.Add(exitBtn);

            CancelButton = cancelBtn;
            HandleCreated += delegate(object sender, EventArgs e)
            {
                NativeWin32.SetDarkTitleBar(Handle, true);
            };
        }
    }

    internal sealed class FirstRunSetupForm : Form
    {
        private readonly Color bgInk = Color.FromArgb(11, 13, 18);
        private readonly Color bgCard = Color.FromArgb(19, 22, 31);
        private readonly Color bgCardSelected = Color.FromArgb(28, 32, 45);
        private readonly Color borderMuted = Color.FromArgb(40, 46, 63);
        private readonly Color accentViolet = Color.FromArgb(129, 140, 248);
        private readonly Color accentVioletHover = Color.FromArgb(165, 180, 252);
        private readonly Color textPrimary = Color.FromArgb(243, 244, 246);
        private readonly Color textMuted = Color.FromArgb(142, 151, 168);

        private Panel fastCard;
        private Panel fullCard;
        private RadioButton rbFast;
        private RadioButton rbFull;
        private CheckBox chkShortcut;

        public SetupChoice SelectedChoice { get; private set; }
        public bool CreateShortcuts { get; private set; }

        public FirstRunSetupForm(string iconPath)
        {
            SelectedChoice = SetupChoice.Cancel;
            CreateShortcuts = true;

            Text = "Delights Vox - First-Time Setup";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            BackColor = bgInk;
            ForeColor = textPrimary;
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(540, 412);

            if (File.Exists(iconPath))
            {
                try { Icon = new Icon(iconPath); } catch { }
            }

            HandleCreated += delegate(object sender, EventArgs e)
            {
                NativeWin32.SetDarkTitleBar(Handle, true);
            };

            Label titleLabel = new Label();
            titleLabel.Text = "Welcome to Delights Vox";
            titleLabel.Font = new Font("Segoe UI", 14f, FontStyle.Bold);
            titleLabel.ForeColor = textPrimary;
            titleLabel.Location = new Point(24, 20);
            titleLabel.Size = new Size(492, 30);
            Controls.Add(titleLabel);

            Label subtitleLabel = new Label();
            subtitleLabel.Text = "First-time setup is required on this PC. Choose your preferred mode:";
            subtitleLabel.Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);
            subtitleLabel.ForeColor = textMuted;
            subtitleLabel.Location = new Point(24, 52);
            subtitleLabel.Size = new Size(492, 22);
            Controls.Add(subtitleLabel);

            fastCard = CreateOptionCard(
                new Point(24, 88),
                "Recommended Setup - Auto-Detect GPU / CPU",
                "Automatically detects your NVIDIA GPU & matching CUDA PyTorch wheel\n(or CPU fallback), installs Python 3.10-3.12, VoxCPM2, and local Studio.",
                true,
                out rbFast
            );
            Controls.Add(fastCard);

            fullCard = CreateOptionCard(
                new Point(24, 198),
                "CPU-Only Setup (No NVIDIA GPU)",
                "Installs the lightweight CPU PyTorch build and VoxCPM2 for PCs without\nan NVIDIA GPU. GPU support can be added later with --setup.",
                false,
                out rbFull
            );
            Controls.Add(fullCard);

            chkShortcut = new CheckBox();
            chkShortcut.Text = "Create Desktop & Start Menu shortcuts after setup";
            chkShortcut.Checked = true;
            chkShortcut.ForeColor = textPrimary;
            chkShortcut.Location = new Point(26, 314);
            chkShortcut.Size = new Size(480, 24);
            Controls.Add(chkShortcut);

            Button cancelBtn = new Button();
            cancelBtn.Text = "Cancel";
            cancelBtn.FlatStyle = FlatStyle.Flat;
            cancelBtn.FlatAppearance.BorderColor = borderMuted;
            cancelBtn.FlatAppearance.BorderSize = 1;
            cancelBtn.BackColor = bgCard;
            cancelBtn.ForeColor = textMuted;
            cancelBtn.Location = new Point(282, 354);
            cancelBtn.Size = new Size(108, 36);
            cancelBtn.Cursor = Cursors.Hand;
            cancelBtn.Click += delegate(object sender, EventArgs e)
            {
                SelectedChoice = SetupChoice.Cancel;
                DialogResult = DialogResult.Cancel;
                Close();
            };
            Controls.Add(cancelBtn);

            Button startBtn = new Button();
            startBtn.Text = "Start Setup";
            startBtn.FlatStyle = FlatStyle.Flat;
            startBtn.FlatAppearance.BorderSize = 0;
            startBtn.FlatAppearance.MouseOverBackColor = accentVioletHover;
            startBtn.BackColor = accentViolet;
            startBtn.ForeColor = Color.White;
            startBtn.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            startBtn.Location = new Point(400, 354);
            startBtn.Size = new Size(116, 36);
            startBtn.Cursor = Cursors.Hand;
            startBtn.Click += delegate(object sender, EventArgs e)
            {
                SelectedChoice = rbFull.Checked ? SetupChoice.FullLocalGpu : SetupChoice.FastOnline;
                CreateShortcuts = chkShortcut.Checked;
                DialogResult = DialogResult.OK;
                Close();
            };
            Controls.Add(startBtn);

            AcceptButton = startBtn;
            CancelButton = cancelBtn;
            RefreshCardStyles();
        }

        private Panel CreateOptionCard(Point location, string heading, string description, bool isDefault, out RadioButton radio)
        {
            Panel card = new Panel();
            card.Location = location;
            card.Size = new Size(492, 96);
            card.BackColor = isDefault ? bgCardSelected : bgCard;
            card.Cursor = Cursors.Hand;

            RadioButton rb = new RadioButton();
            rb.Text = heading;
            rb.Checked = isDefault;
            rb.Font = new Font("Segoe UI", 10.5f, FontStyle.Bold);
            rb.ForeColor = textPrimary;
            rb.Location = new Point(16, 12);
            rb.Size = new Size(460, 24);
            rb.Cursor = Cursors.Hand;
            rb.CheckedChanged += delegate(object sender, EventArgs e)
            {
                if (rb.Checked)
                {
                    if (rb == rbFast && rbFull != null) rbFull.Checked = false;
                    if (rb == rbFull && rbFast != null) rbFast.Checked = false;
                    RefreshCardStyles();
                }
            };
            card.Controls.Add(rb);

            Label desc = new Label();
            desc.Text = description;
            desc.Font = new Font("Segoe UI", 8.8f, FontStyle.Regular);
            desc.ForeColor = textMuted;
            desc.Location = new Point(36, 40);
            desc.Size = new Size(442, 46);
            desc.Cursor = Cursors.Hand;
            card.Controls.Add(desc);

            EventHandler selectHandler = delegate(object sender, EventArgs e) { rb.Checked = true; };
            card.Click += selectHandler;
            desc.Click += selectHandler;

            card.Paint += delegate(object sender, PaintEventArgs e)
            {
                bool active = rb.Checked;
                Color borderColor = active ? accentViolet : borderMuted;
                int thickness = active ? 2 : 1;
                using (Pen pen = new Pen(borderColor, thickness))
                {
                    Rectangle rect = new Rectangle(
                        thickness / 2,
                        thickness / 2,
                        card.Width - thickness,
                        card.Height - thickness
                    );
                    e.Graphics.DrawRectangle(pen, rect);
                }
            };

            radio = rb;
            return card;
        }

        private void RefreshCardStyles()
        {
            if (fastCard != null && rbFast != null)
            {
                fastCard.BackColor = rbFast.Checked ? bgCardSelected : bgCard;
                fastCard.Invalidate();
            }
            if (fullCard != null && rbFull != null)
            {
                fullCard.BackColor = rbFull.Checked ? bgCardSelected : bgCard;
                fullCard.Invalidate();
            }
        }
    }

    internal sealed class StudioMainForm : Form
    {
        private const string AppUrl = "http://127.0.0.1:7860";
        private const string HealthUrl = "http://127.0.0.1:7860/api/health";
        private static readonly HashSet<string> AllowedEditMenuItems = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "undo",
            "redo",
            "cut",
            "copy",
            "paste",
            "pasteAndMatchStyle",
            "delete",
            "selectAll"
        };

        private readonly string repoRoot;
        private readonly string stateFilePath;
        private readonly string logFilePath;
        private readonly object logLock = new object();

        private WebView2 webView;
        private Panel splashPanel;
        private Label splashStatusLabel;
        private Process nextProcess;
        private StreamWriter logWriter;

        private bool webBridgeReady = false;
        private bool allowClose = false;
        private bool isShuttingDown = false;
        private System.Windows.Forms.Timer exitFallbackTimer;

        public StudioMainForm(string repoRoot, string iconPath)
        {
            this.repoRoot = repoRoot;
            this.stateFilePath = Path.Combine(repoRoot, "data", "window-state.ini");
            this.logFilePath = Path.Combine(repoRoot, "data", "logs", "studio-server.log");

            Text = "Delights Vox";
            BackColor = Color.FromArgb(11, 13, 18);
            ForeColor = Color.FromArgb(243, 244, 246);
            MinimumSize = new Size(980, 660);
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1340, 860);

            if (File.Exists(iconPath))
            {
                try { Icon = new Icon(iconPath); } catch { }
            }

            RestoreWindowBounds();
            BuildSplashUi();

            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            webView.Visible = false;
            webView.DefaultBackgroundColor = Color.FromArgb(11, 13, 18);
            Controls.Add(webView);
            splashPanel.BringToFront();

            HandleCreated += delegate(object sender, EventArgs e)
            {
                NativeWin32.SetDarkTitleBar(Handle, true);
            };
            Shown += OnFormShown;
            FormClosing += OnFormClosing;
        }

        private void BuildSplashUi()
        {
            splashPanel = new Panel();
            splashPanel.Dock = DockStyle.Fill;
            splashPanel.BackColor = Color.FromArgb(11, 13, 18);

            TableLayoutPanel centerLayout = new TableLayoutPanel();
            centerLayout.Dock = DockStyle.Fill;
            centerLayout.ColumnCount = 1;
            centerLayout.RowCount = 3;
            centerLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 50f));
            centerLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            centerLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 50f));

            Panel card = new Panel();
            card.Size = new Size(380, 118);
            card.BackColor = Color.FromArgb(19, 22, 31);
            card.Anchor = AnchorStyles.None;
            card.Paint += delegate(object sender, PaintEventArgs e)
            {
                using (Pen pen = new Pen(Color.FromArgb(40, 46, 63), 1))
                {
                    e.Graphics.DrawRectangle(pen, 0, 0, card.Width - 1, card.Height - 1);
                }
                using (SolidBrush brush = new SolidBrush(Color.FromArgb(129, 140, 248)))
                {
                    e.Graphics.FillRectangle(brush, 0, 0, card.Width, 3);
                }
            };

            Label title = new Label();
            title.Text = "Delights Vox";
            title.Font = new Font("Segoe UI", 14f, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(243, 244, 246);
            title.TextAlign = ContentAlignment.MiddleCenter;
            title.Location = new Point(16, 22);
            title.Size = new Size(348, 32);
            card.Controls.Add(title);

            splashStatusLabel = new Label();
            splashStatusLabel.Text = "Starting local studio engine...";
            splashStatusLabel.Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);
            splashStatusLabel.ForeColor = Color.FromArgb(142, 151, 168);
            splashStatusLabel.TextAlign = ContentAlignment.MiddleCenter;
            splashStatusLabel.Location = new Point(16, 60);
            splashStatusLabel.Size = new Size(348, 26);
            card.Controls.Add(splashStatusLabel);

            centerLayout.Controls.Add(card, 0, 1);
            splashPanel.Controls.Add(centerLayout);
            Controls.Add(splashPanel);
        }

        private async void OnFormShown(object sender, EventArgs e)
        {
            try
            {
                SetSplashStatus("Starting local studio server...");
                await Task.Run(delegate { StartNextServer(); });

                SetSplashStatus("Waiting for studio readiness...");
                bool serverReady = await WaitForHealthAsync(45000);
                if (!serverReady)
                {
                    SetSplashStatus("Studio server did not respond. Check data\\logs\\studio-server.log.");
                    return;
                }

                SetSplashStatus("Initializing native studio window...");
                string userDataFolder = Path.Combine(repoRoot, "data", "webview2-profile");
                Directory.CreateDirectory(userDataFolder);

                CoreWebView2EnvironmentOptions envOpts = new CoreWebView2EnvironmentOptions();
                envOpts.AdditionalBrowserArguments = "--disable-features=ElasticOverscroll,OverscrollHistoryNavigation";
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataFolder, envOpts);
                await webView.EnsureCoreWebView2Async(env);

                ConfigureWebView(webView.CoreWebView2);

                webView.NavigationCompleted += delegate(object navSender, CoreWebView2NavigationCompletedEventArgs navArgs)
                {
                    if (!webView.Visible)
                    {
                        webView.Visible = true;
                        splashPanel.Visible = false;
                    }
                };

                webView.CoreWebView2.Navigate(AppUrl);
            }
            catch (Exception ex)
            {
                SetSplashStatus("Startup error: " + ex.Message);
                MessageBox.Show(
                    "Failed to initialize Delights Vox:\n\n" + ex.Message,
                    "Delights Vox",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private void ConfigureWebView(CoreWebView2 core)
        {
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsBuiltInErrorPageEnabled = false;

            try { core.Settings.IsPinchZoomEnabled = false; } catch { }
            try { core.Settings.IsSwipeNavigationEnabled = false; } catch { }

            // Native context menu filtering: disabled on chrome, Cut/Copy/Paste only on editable/selected text
            core.ContextMenuRequested += delegate(object sender, CoreWebView2ContextMenuRequestedEventArgs args)
            {
                bool isEditable = args.ContextMenuTarget != null && args.ContextMenuTarget.IsEditable;
                bool hasSelection = args.ContextMenuTarget != null && args.ContextMenuTarget.HasSelection;

                if (!isEditable && !hasSelection)
                {
                    args.Handled = true;
                    return;
                }

                IList<CoreWebView2ContextMenuItem> items = args.MenuItems;
                for (int i = items.Count - 1; i >= 0; i--)
                {
                    CoreWebView2ContextMenuItem item = items[i];
                    if (item.Kind == CoreWebView2ContextMenuItemKind.Separator)
                    {
                        continue;
                    }
                    if (!AllowedEditMenuItems.Contains(item.Name ?? ""))
                    {
                        items.RemoveAt(i);
                    }
                }

                // Clean up leading, trailing, or consecutive separators
                for (int i = items.Count - 1; i >= 0; i--)
                {
                    if (items[i].Kind == CoreWebView2ContextMenuItemKind.Separator)
                    {
                        bool isEdge = (i == 0 || i == items.Count - 1);
                        bool isDup = (i > 0 && items[i - 1].Kind == CoreWebView2ContextMenuItemKind.Separator);
                        if (isEdge || isDup)
                        {
                            items.RemoveAt(i);
                        }
                    }
                }

                if (items.Count == 0)
                {
                    args.Handled = true;
                }
            };

            // Route external links to the system default browser
            core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs args)
            {
                args.Handled = true;
                string uri = args.Uri ?? "";
                if ((uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                     uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) &&
                    !uri.StartsWith("http://127.0.0.1", StringComparison.OrdinalIgnoreCase) &&
                    !uri.StartsWith("http://localhost", StringComparison.OrdinalIgnoreCase))
                {
                    try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
                }
            };

            // Native desktop Save As dialog — suppresses Chromium browser download bar completely
            core.DownloadStarting += delegate(object sender, CoreWebView2DownloadStartingEventArgs args)
            {
                args.Handled = true;
                string suggested = Path.GetFileName(args.ResultFilePath ?? "");
                if (string.IsNullOrWhiteSpace(suggested)) suggested = "delights-vox.wav";
                string ext = Path.GetExtension(suggested).ToLowerInvariant();

                CoreWebView2Deferral deferral = args.GetDeferral();
                BeginInvoke((MethodInvoker)delegate
                {
                    try
                    {
                        using (SaveFileDialog dlg = new SaveFileDialog())
                        {
                            dlg.Title = "Save File — Delights Vox";
                            dlg.FileName = suggested;
                            dlg.OverwritePrompt = true;
                            dlg.AddExtension = true;
                            if (!string.IsNullOrWhiteSpace(lastSaveDirectory) && Directory.Exists(lastSaveDirectory))
                            {
                                dlg.InitialDirectory = lastSaveDirectory;
                            }

                            if (ext == ".srt")
                            {
                                dlg.Filter = "SubRip Subtitle (*.srt)|*.srt|All Files (*.*)|*.*";
                                dlg.DefaultExt = "srt";
                            }
                            else if (ext == ".wav")
                            {
                                dlg.Filter = "WAV Audio (*.wav)|*.wav|All Files (*.*)|*.*";
                                dlg.DefaultExt = "wav";
                            }
                            else
                            {
                                dlg.Filter = "All Files (*.*)|*.*";
                            }

                            if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.FileName))
                            {
                                args.ResultFilePath = dlg.FileName;
                                string chosenDir = Path.GetDirectoryName(dlg.FileName);
                                if (!string.IsNullOrWhiteSpace(chosenDir)) lastSaveDirectory = chosenDir;
                            }
                            else
                            {
                                args.Cancel = true;
                            }
                        }
                    }
                    catch
                    {
                        args.Cancel = true;
                    }
                    finally
                    {
                        deferral.Complete();
                    }
                });
            };

            core.WebMessageReceived += OnWebMessageReceived;
        }

        private string lastSaveDirectory = "";

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string msg = e.WebMessageAsJson ?? "";
            if (msg.Contains("\"bridge-ready\""))
            {
                webBridgeReady = true;
            }
            else if (msg.Contains("\"exit-prompt-opened\""))
            {
                StopExitFallbackTimer();
            }
            else if (msg.Contains("\"cancel-exit\""))
            {
                StopExitFallbackTimer();
            }
            else if (msg.Contains("\"confirm-exit\""))
            {
                StopExitFallbackTimer();
                BeginShutdownAndClose();
            }
            else if (msg.Contains("\"theme\""))
            {
                bool isLight = msg.Contains("\"light\"");
                NativeWin32.SetDarkTitleBar(Handle, !isLight);
                Color themeBg = isLight ? Color.FromArgb(247, 248, 250) : Color.FromArgb(11, 13, 18);
                BackColor = themeBg;
                if (webView != null) { webView.DefaultBackgroundColor = themeBg; }
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (allowClose)
            {
                SaveWindowBounds();
                CleanupBeforeExit();
                return;
            }

            if (e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;

                if (webBridgeReady && webView != null && webView.CoreWebView2 != null && webView.Visible)
                {
                    StartExitFallbackTimer();
                    try
                    {
                        webView.CoreWebView2.PostWebMessageAsJson("{\"type\":\"request-exit\"}");
                        return;
                    }
                    catch
                    {
                        StopExitFallbackTimer();
                    }
                }

                ShowNativeExitFallback();
                return;
            }

            // System shutdown / Task Manager close
            SaveWindowBounds();
            CleanupBeforeExit();
        }

        private void StartExitFallbackTimer()
        {
            StopExitFallbackTimer();
            exitFallbackTimer = new System.Windows.Forms.Timer();
            exitFallbackTimer.Interval = 900;
            exitFallbackTimer.Tick += delegate(object s, EventArgs args)
            {
                StopExitFallbackTimer();
                ShowNativeExitFallback();
            };
            exitFallbackTimer.Start();
        }

        private void StopExitFallbackTimer()
        {
            if (exitFallbackTimer != null)
            {
                exitFallbackTimer.Stop();
                exitFallbackTimer.Dispose();
                exitFallbackTimer = null;
            }
        }

        private void ShowNativeExitFallback()
        {
            using (NativeExitDialog dlg = new NativeExitDialog(Icon))
            {
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    BeginShutdownAndClose();
                }
            }
        }

        private async void BeginShutdownAndClose()
        {
            if (isShuttingDown) return;
            isShuttingDown = true;

            SaveWindowBounds();
            SetSplashStatus("Stopping servers and releasing GPU VRAM...");
            splashPanel.Visible = true;
            splashPanel.BringToFront();
            if (webView != null)
            {
                webView.Visible = false;
            }

            await Task.Run(delegate { CleanupBeforeExit(); });

            allowClose = true;
            Close();
        }

        private void StartNextServer()
        {
            // Clean any stale listener on port 7860 before launching
            Program.KillListeningPorts(new int[] { 7860 });

            string localServerDir = Path.Combine(repoRoot, "local-server");
            string pyExe = Path.Combine(localServerDir, ".voxcpm-venv", "Scripts", "python.exe");
            string serverPy = Path.Combine(localServerDir, "server.py");
            if (!File.Exists(pyExe))
            {
                throw new FileNotFoundException("Local Python venv not found. Run setup first.", pyExe);
            }
            if (!File.Exists(serverPy))
            {
                throw new FileNotFoundException("local-server/server.py not found.", serverPy);
            }

            PrepareLogFile();

            string machinePath = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine) ?? "";
            string userPath = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User) ?? "";

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = pyExe;
            psi.Arguments = "-u \"" + serverPy + "\"";
            psi.WorkingDirectory = localServerDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.EnvironmentVariables["PATH"] = machinePath + ";" + userPath;
            psi.EnvironmentVariables["NODE_ENV"] = "production";
            psi.EnvironmentVariables["HOSTNAME"] = "127.0.0.1";
            psi.EnvironmentVariables["VOXCPM_HOST"] = "127.0.0.1";
            psi.EnvironmentVariables["VOXCPM_PORT"] = "7860";
            psi.EnvironmentVariables["PYTHONUNBUFFERED"] = "1";

            nextProcess = new Process();
            nextProcess.StartInfo = psi;
            nextProcess.OutputDataReceived += delegate(object s, DataReceivedEventArgs ev) { WriteLogLine(ev.Data); };
            nextProcess.ErrorDataReceived += delegate(object s, DataReceivedEventArgs ev) { WriteLogLine(ev.Data); };
            nextProcess.Start();
            nextProcess.BeginOutputReadLine();
            nextProcess.BeginErrorReadLine();
        }

        private void PrepareLogFile()
        {
            try
            {
                string logDir = Path.GetDirectoryName(logFilePath);
                if (!string.IsNullOrEmpty(logDir))
                {
                    Directory.CreateDirectory(logDir);
                }

                // Rotate/truncate log if larger than 5 MB
                FileInfo fi = new FileInfo(logFilePath);
                bool truncate = fi.Exists && fi.Length > (5 * 1024 * 1024);
                logWriter = new StreamWriter(logFilePath, !truncate);
                logWriter.AutoFlush = true;
                logWriter.WriteLine("--- Session started at " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ---");
            }
            catch { }
        }

        private void WriteLogLine(string line)
        {
            if (line == null || logWriter == null) return;
            lock (logLock)
            {
                try { logWriter.WriteLine(line); } catch { }
            }
        }

        private async Task<bool> WaitForHealthAsync(int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (nextProcess != null && nextProcess.HasExited)
                {
                    return false;
                }

                bool ok = await Task.Run(delegate
                {
                    try
                    {
                        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(HealthUrl);
                        req.Method = "GET";
                        req.Timeout = 1000;
                        using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                        {
                            return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 400;
                        }
                    }
                    catch
                    {
                        return false;
                    }
                });

                if (ok) return true;
                await Task.Delay(250);
            }
            return false;
        }

        private void CleanupBeforeExit()
        {
            try
            {
                if (nextProcess != null && !nextProcess.HasExited)
                {
                    Program.TaskKillTree(nextProcess.Id);
                }
            }
            catch { }

            Program.ForceStopServersSilent(repoRoot);

            lock (logLock)
            {
                if (logWriter != null)
                {
                    try { logWriter.Dispose(); } catch { }
                    logWriter = null;
                }
            }
        }

        private void SetSplashStatus(string text)
        {
            if (splashStatusLabel == null || splashStatusLabel.IsDisposed) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action(delegate { SetSplashStatus(text); }));
                return;
            }
            splashStatusLabel.Text = text;
        }

        private void SaveWindowBounds()
        {
            try
            {
                string dir = Path.GetDirectoryName(stateFilePath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

                Rectangle bounds = (WindowState == FormWindowState.Normal) ? Bounds : RestoreBounds;
                string[] lines = new string[]
                {
                    "X=" + bounds.X,
                    "Y=" + bounds.Y,
                    "W=" + bounds.Width,
                    "H=" + bounds.Height,
                    "Maximized=" + (WindowState == FormWindowState.Maximized ? "1" : "0")
                };
                File.WriteAllLines(stateFilePath, lines);
            }
            catch { }
        }

        private void RestoreWindowBounds()
        {
            try
            {
                if (!File.Exists(stateFilePath)) return;
                int x = 0, y = 0, w = 1340, h = 860;
                bool hasX = false, hasY = false, maximized = false;

                foreach (string rawLine in File.ReadAllLines(stateFilePath))
                {
                    int idx = rawLine.IndexOf('=');
                    if (idx <= 0) continue;
                    string key = rawLine.Substring(0, idx).Trim();
                    string val = rawLine.Substring(idx + 1).Trim();
                    int parsed;
                    if (key == "X" && int.TryParse(val, out parsed)) { x = parsed; hasX = true; }
                    else if (key == "Y" && int.TryParse(val, out parsed)) { y = parsed; hasY = true; }
                    else if (key == "W" && int.TryParse(val, out parsed) && parsed >= 980) { w = parsed; }
                    else if (key == "H" && int.TryParse(val, out parsed) && parsed >= 660) { h = parsed; }
                    else if (key == "Maximized" && val == "1") { maximized = true; }
                }

                if (hasX && hasY)
                {
                    Rectangle candidate = new Rectangle(x, y, w, h);
                    bool visibleOnAnyScreen = false;
                    foreach (Screen scr in Screen.AllScreens)
                    {
                        if (scr.WorkingArea.IntersectsWith(candidate))
                        {
                            visibleOnAnyScreen = true;
                            break;
                        }
                    }

                    if (visibleOnAnyScreen)
                    {
                        StartPosition = FormStartPosition.Manual;
                        Bounds = candidate;
                    }
                    else
                    {
                        Size = new Size(w, h);
                    }
                }

                if (maximized)
                {
                    WindowState = FormWindowState.Maximized;
                }
            }
            catch { }
        }
    }

    internal static class Program
    {
        private const string SingleInstanceMutexName = "Local\\DelightsVoxStudio_SingleInstance_v1";
        private static string webViewDirGlobal;

        private static readonly string[] WatchedRootFiles = new string[]
        {
            "package.json",
            "package-lock.json",
            "next.config.ts",
            "next.config.mjs",
            "next.config.js",
            "tailwind.config.ts",
            "tailwind.config.js",
            "postcss.config.js",
            "postcss.config.mjs",
            "tsconfig.json"
        };

        private static bool HasNewerEntriesInTree(string dirPath, DateTime buildTimeUtc)
        {
            if (!Directory.Exists(dirPath)) return false;
            try
            {
                if (Directory.GetLastWriteTimeUtc(dirPath) > buildTimeUtc) return true;

                foreach (string subDir in Directory.EnumerateDirectories(dirPath, "*", SearchOption.AllDirectories))
                {
                    if (Directory.GetLastWriteTimeUtc(subDir) > buildTimeUtc) return true;
                }
                foreach (string filePath in Directory.EnumerateFiles(dirPath, "*", SearchOption.AllDirectories))
                {
                    if (File.GetLastWriteTimeUtc(filePath) > buildTimeUtc) return true;
                }
            }
            catch { }
            return false;
        }

        private static bool NeedsRebuild(string repoRoot, out bool needsNpmInstall)
        {
            needsNpmInstall = false;
            string buildIdPath = Path.Combine(repoRoot, ".next", "BUILD_ID");
            if (!File.Exists(buildIdPath))
            {
                return true;
            }

            DateTime buildTimeUtc = File.GetLastWriteTimeUtc(buildIdPath);

            string installedLockPath = Path.Combine(repoRoot, "node_modules", ".package-lock.json");
            DateTime installedTimeUtc = File.Exists(installedLockPath)
                ? File.GetLastWriteTimeUtc(installedLockPath)
                : buildTimeUtc;

            string pkgJsonPath = Path.Combine(repoRoot, "package.json");
            string pkgLockPath = Path.Combine(repoRoot, "package-lock.json");
            if ((File.Exists(pkgJsonPath) && File.GetLastWriteTimeUtc(pkgJsonPath) > installedTimeUtc) ||
                (File.Exists(pkgLockPath) && File.GetLastWriteTimeUtc(pkgLockPath) > installedTimeUtc))
            {
                needsNpmInstall = true;
                return true;
            }

            foreach (string relName in WatchedRootFiles)
            {
                string fullPath = Path.Combine(repoRoot, relName);
                if (File.Exists(fullPath) && File.GetLastWriteTimeUtc(fullPath) > buildTimeUtc)
                {
                    return true;
                }
            }

            if (HasNewerEntriesInTree(Path.Combine(repoRoot, "src"), buildTimeUtc)) return true;
            if (HasNewerEntriesInTree(Path.Combine(repoRoot, "public"), buildTimeUtc)) return true;

            return false;
        }

        private static bool RunPowerShellVisible(string repoRoot, string arguments)
        {
            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = "powershell.exe";
            info.Arguments = arguments;
            info.WorkingDirectory = repoRoot;
            info.UseShellExecute = true;

            using (Process proc = Process.Start(info))
            {
                if (proc == null) return false;
                proc.WaitForExit();
                return proc.ExitCode == 0;
            }
        }

        public static void TaskKillTree(int pid)
        {
            if (pid <= 0) return;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "taskkill.exe";
                psi.Arguments = "/PID " + pid + " /T /F";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(5000);
                }
            }
            catch { }
        }

        public static void KillListeningPorts(int[] ports)
        {
            string portList = string.Join(",", ports);
            string cmd =
                "$ports=@(" + portList + "); " +
                "$pids=Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; " +
                "foreach($p in $pids){ if($p -gt 0){ Stop-Process -Id $p -Force -ErrorAction SilentlyContinue } }";

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "powershell.exe";
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command \"" + cmd + "\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;

            try
            {
                using (Process proc = Process.Start(psi))
                {
                    if (proc != null) proc.WaitForExit(8000);
                }
            }
            catch { }
        }

        public static void ForceStopServersSilent(string repoRoot)
        {
            string pidFile = Path.Combine(repoRoot, "data", "voxcpm-local.pid");
            try
            {
                if (File.Exists(pidFile))
                {
                    string[] lines = File.ReadAllLines(pidFile);
                    int savedPid;
                    if (lines.Length > 0 && int.TryParse(lines[0].Trim(), out savedPid) && savedPid > 0)
                    {
                        TaskKillTree(savedPid);
                    }
                    File.Delete(pidFile);
                }
            }
            catch { }

            KillListeningPorts(new int[] { 7860 });
        }

        private static void FocusExistingInstance()
        {
            IntPtr hwnd = NativeWin32.FindWindow(null, "Delights Vox");
            if (hwnd != IntPtr.Zero)
            {
                if (NativeWin32.IsIconic(hwnd))
                {
                    NativeWin32.ShowWindow(hwnd, NativeWin32.SW_RESTORE);
                }
                NativeWin32.SetForegroundWindow(hwnd);
            }
        }

        private static Assembly ResolveWebViewAssembly(object sender, ResolveEventArgs args)
        {
            if (string.IsNullOrEmpty(webViewDirGlobal)) return null;
            string name = new AssemblyName(args.Name).Name + ".dll";
            string candidate = Path.Combine(webViewDirGlobal, name);
            if (File.Exists(candidate))
            {
                return Assembly.LoadFrom(candidate);
            }
            return null;
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static void RunStudioWindow(string repoRoot, string iconPath)
        {
            using (StudioMainForm mainForm = new StudioMainForm(repoRoot, iconPath))
            {
                Application.Run(mainForm);
            }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            NativeWin32.EnableHighDpi();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string repoRoot = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            string setupRunner = Path.Combine(repoRoot, "scripts", "run-first-setup.ps1");
            string iconPath = Path.Combine(repoRoot, "public", "assets", "icons", "delights-vox.ico");

            webViewDirGlobal = Path.Combine(repoRoot, "scripts", "launcher", "webview2");
            AppDomain.CurrentDomain.AssemblyResolve += ResolveWebViewAssembly;

            bool forceSetup = false;
            bool forceRebuild = false;
            bool forceStop = false;

            if (args != null)
            {
                foreach (string arg in args)
                {
                    if (string.Equals(arg, "--stop", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(arg, "-stop", StringComparison.OrdinalIgnoreCase))
                    {
                        forceStop = true;
                        break;
                    }
                    if (string.Equals(arg, "--setup", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(arg, "-setup", StringComparison.OrdinalIgnoreCase))
                    {
                        forceSetup = true;
                    }
                    if (string.Equals(arg, "--rebuild", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(arg, "-rebuild", StringComparison.OrdinalIgnoreCase))
                    {
                        forceRebuild = true;
                    }
                }
            }

            if (forceStop)
            {
                ForceStopServersSilent(repoRoot);
                MessageBox.Show(
                    "Delights Vox stopped and GPU VRAM released.",
                    "Delights Vox",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
                return;
            }

            bool createdNew;
            using (Mutex singleInstanceMutex = new Mutex(true, SingleInstanceMutexName, out createdNew))
            {
                if (!createdNew)
                {
                    FocusExistingInstance();
                    return;
                }

                bool hasVenv = File.Exists(Path.Combine(repoRoot, "local-server", ".voxcpm-venv", "Scripts", "python.exe"));
                bool hasStaticUi = File.Exists(Path.Combine(repoRoot, "out", "index.html"));

                // 1. First-time setup (Python FastAPI venv + static UI)
                if (forceSetup || !hasVenv || !hasStaticUi)
                {
                    if (!File.Exists(setupRunner))
                    {
                        MessageBox.Show(
                            "First-time setup script (scripts\\run-first-setup.ps1) is missing.",
                            "Delights Vox",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }

                    SetupChoice choice;
                    bool createShortcuts;
                    using (FirstRunSetupForm form = new FirstRunSetupForm(iconPath))
                    {
                        if (form.ShowDialog() != DialogResult.OK || form.SelectedChoice == SetupChoice.Cancel)
                        {
                            return;
                        }
                        choice = form.SelectedChoice;
                        createShortcuts = form.CreateShortcuts;
                    }

                    string modeArg = choice == SetupChoice.FullLocalGpu ? "Cpu" : "Auto";
                    string shortcutArg = createShortcuts ? " -CreateShortcut" : "";
                    string psArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + setupRunner + "\" -Mode " + modeArg + shortcutArg;

                    if (!RunPowerShellVisible(repoRoot, psArgs))
                    {
                        return;
                    }
                }
                // 2. Explicit rebuild only (--rebuild flag); runtime requires no Node.js or .next
                else if (forceRebuild)
                {
                    if (File.Exists(setupRunner))
                    {
                        string rebuildArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + setupRunner + "\" -Mode Rebuild";
                        if (!RunPowerShellVisible(repoRoot, rebuildArgs))
                        {
                            return;
                        }
                    }
                }

                // 3. Pre-load WebView2 native loader from scripts/launcher/webview2
                string loaderPath = Path.Combine(webViewDirGlobal, "WebView2Loader.dll");
                if (!File.Exists(loaderPath))
                {
                    MessageBox.Show(
                        "Missing WebView2 runtime bindings in scripts\\launcher\\webview2.\nRun scripts\\build-exe-launchers.ps1 to restore them.",
                        "Delights Vox",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }
                NativeWin32.SetDllDirectory(webViewDirGlobal);
                NativeWin32.LoadLibrary(loaderPath);

                // 4. Launch native WebView2 Studio window
                RunStudioWindow(repoRoot, iconPath);
            }
        }
    }
}