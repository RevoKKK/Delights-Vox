using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[assembly: AssemblyTitle("Delights Voice Clone")]
[assembly: AssemblyDescription("Local-first Burmese & English AI Voice Cloning Desktop Studio")]
[assembly: AssemblyProduct("Delights Voice Clone")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace DelightsLauncher
{
    internal enum SetupChoice
    {
        Cancel,
        FastOnline,
        FullLocalGpu
    }

    internal sealed class FirstRunSetupForm : Form
    {
        private readonly Color bgInk = Color.FromArgb(10, 13, 20);
        private readonly Color bgCard = Color.FromArgb(18, 23, 34);
        private readonly Color bgCardSelected = Color.FromArgb(14, 34, 44);
        private readonly Color borderMuted = Color.FromArgb(42, 54, 76);
        private readonly Color accentTeal = Color.FromArgb(0, 174, 183);
        private readonly Color accentTealHover = Color.FromArgb(6, 182, 212);
        private readonly Color textPrimary = Color.FromArgb(241, 245, 249);
        private readonly Color textMuted = Color.FromArgb(148, 163, 184);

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

            Text = "Delights Voice Clone — First-Time Setup";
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
                try
                {
                    Icon = new Icon(iconPath);
                }
                catch { }
            }

            Label titleLabel = new Label();
            titleLabel.Text = "Welcome to Delights Voice Clone";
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
                "Fast Setup — Online (Hugging Face)",
                "Quick start (~1–2 min). Installs Node.js (if needed) and builds the Studio.\nWorks on any PC without an NVIDIA GPU. Local GPU can be added later.",
                true,
                out rbFast
            );
            Controls.Add(fastCard);

            fullCard = CreateOptionCard(
                new Point(24, 198),
                "Full Setup — Local NVIDIA GPU + Online (HF)",
                "Complete offline engine (~5–15 min). Checks Node.js, Python 3.10–3.12,\nNVIDIA CUDA, PyTorch, VoxCPM2, and builds the Studio.",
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
            startBtn.FlatAppearance.MouseOverBackColor = accentTealHover;
            startBtn.BackColor = accentTeal;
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

            EventHandler selectHandler = delegate(object sender, EventArgs e)
            {
                rb.Checked = true;
            };
            card.Click += selectHandler;
            desc.Click += selectHandler;

            card.Paint += delegate(object sender, PaintEventArgs e)
            {
                bool active = rb.Checked;
                Color borderColor = active ? accentTeal : borderMuted;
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

    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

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

        private static bool NeedsRebuild(string repoRoot, out bool needsNpmInstall)
        {
            needsNpmInstall = false;
            string buildIdPath = Path.Combine(repoRoot, ".next", "BUILD_ID");
            if (!File.Exists(buildIdPath))
            {
                return true;
            }

            DateTime buildTimeUtc = File.GetLastWriteTimeUtc(buildIdPath);

            // Check if package.json / package-lock.json is newer than installed node_modules lockfile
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

            // Check root build config files
            foreach (string relName in WatchedRootFiles)
            {
                string fullPath = Path.Combine(repoRoot, relName);
                if (File.Exists(fullPath) && File.GetLastWriteTimeUtc(fullPath) > buildTimeUtc)
                {
                    return true;
                }
            }

            // Check all files inside src/
            string srcDir = Path.Combine(repoRoot, "src");
            if (Directory.Exists(srcDir))
            {
                try
                {
                    foreach (string filePath in Directory.EnumerateFiles(srcDir, "*", SearchOption.AllDirectories))
                    {
                        if (File.GetLastWriteTimeUtc(filePath) > buildTimeUtc)
                        {
                            return true;
                        }
                    }
                }
                catch { }
            }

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

        private static void ForceStopServers(string repoRoot)
        {
            string pidFile = Path.Combine(repoRoot, "data", "voxcpm-local.pid");
            string escapedPidFile = pidFile.Replace("'", "''");

            string stopCommand =
                "$ports=@(7860,3000); " +
                "$pids=Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; " +
                "foreach($p in $pids){ if($p -gt 0){ Stop-Process -Id $p -Force -ErrorAction SilentlyContinue } }; " +
                "$pidFile='" + escapedPidFile + "'; " +
                "if(Test-Path $pidFile){ $saved=(Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1); if($saved -match '^\\d+$'){ Stop-Process -Id ([int]$saved) -Force -ErrorAction SilentlyContinue }; Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }";

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "powershell.exe";
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command \"" + stopCommand + "\"";
            psi.WorkingDirectory = repoRoot;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;

            try
            {
                using (Process proc = Process.Start(psi))
                {
                    if (proc != null)
                    {
                        proc.WaitForExit(15000);
                    }
                }
            }
            catch { }

            MessageBox.Show(
                "Delights Voice Clone stopped and GPU VRAM released.",
                "Delights Voice Clone",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
        }

        [STAThread]
        private static void Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string repoRoot = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            string launchScript = Path.Combine(repoRoot, "scripts", "launch-delights.ps1");
            string setupRunner = Path.Combine(repoRoot, "scripts", "run-first-setup.ps1");
            string iconPath = Path.Combine(repoRoot, "public", "assets", "icons", "delights-voice.ico");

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
                ForceStopServers(repoRoot);
                return;
            }

            if (!File.Exists(launchScript))
            {
                MessageBox.Show(
                    "Could not find scripts\\launch-delights.ps1.\nPlease keep Delights-Voice-Clone.exe inside the project root folder.",
                    "Delights Voice Clone",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            bool hasNext = File.Exists(Path.Combine(repoRoot, "node_modules", "next", "dist", "bin", "next"));
            bool hasBuild = File.Exists(Path.Combine(repoRoot, ".next", "BUILD_ID"));

            // 1. First-time setup (no node_modules or no initial build, or explicit --setup)
            if (forceSetup || !hasNext || !hasBuild)
            {
                if (!File.Exists(setupRunner))
                {
                    MessageBox.Show(
                        "First-time setup script (scripts\\run-first-setup.ps1) is missing.",
                        "Delights Voice Clone",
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

                string modeArg = choice == SetupChoice.FullLocalGpu ? "Full" : "Fast";
                string shortcutArg = createShortcuts ? " -CreateShortcut" : "";
                string psArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + setupRunner + "\" -Mode " + modeArg + shortcutArg;

                if (!RunPowerShellVisible(repoRoot, psArgs))
                {
                    return;
                }
            }

            // 2. Auto-rebuild when src/ or build config files are newer than .next/BUILD_ID
            else
            {
                bool needsNpmInstall = false;
                bool shouldRebuild = NeedsRebuild(repoRoot, out needsNpmInstall);
                if (forceRebuild || shouldRebuild)
                {
                    if (File.Exists(setupRunner))
                    {
                        string installArg = needsNpmInstall ? " -NeedsInstall" : "";
                        string rebuildArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + setupRunner + "\" -Mode Rebuild" + installArg;
                        if (!RunPowerShellVisible(repoRoot, rebuildArgs))
                        {
                            return;
                        }
                    }
                }
            }


            // 3. Launch Studio silently
            ProcessStartInfo launchInfo = new ProcessStartInfo();
            launchInfo.FileName = "powershell.exe";
            launchInfo.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + launchScript + "\"";
            launchInfo.WorkingDirectory = repoRoot;
            launchInfo.UseShellExecute = false;
            launchInfo.CreateNoWindow = true;
            Process.Start(launchInfo);
        }
    }
}