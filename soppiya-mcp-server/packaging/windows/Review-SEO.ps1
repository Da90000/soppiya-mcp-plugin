# Local review only. No Graph credentials, network calls or file writes.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
$r = [Console]::In.ReadToEnd() | ConvertFrom-Json -AsHashtable
if (-not $r.productId -or -not $r.storeId -or -not $r.before -or -not $r.after) { exit 1 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = [Windows.Forms.Form]::new()
$form.Text = 'Soppiya | Review product SEO'
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.Font = [Drawing.Font]::new('Segoe UI', 10)
$form.ClientSize = [Drawing.Size]::new(790,530)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
function Add-ReviewLabel([int]$x,[int]$y,[string]$text) {
    $label = [Windows.Forms.Label]::new()
    $label.Text = $text
    $label.UseMnemonic = $false
    $label.AutoSize = $true
    $label.Location = [Drawing.Point]::new($x,$y)
    $form.Controls.Add($label)
}
function Add-ReviewValue([int]$x,[int]$y,[int]$w,[int]$h,$value) {
    $box = [Windows.Forms.TextBox]::new()
    $box.Multiline = $true
    $box.ReadOnly = $true
    $box.ScrollBars = 'Vertical'
    $box.WordWrap = $true
    $box.BackColor = [Drawing.Color]::White
    $box.Location = [Drawing.Point]::new($x,$y)
    $box.Size = [Drawing.Size]::new($w,$h)
    $box.Text = if ([string]::IsNullOrEmpty($value)) { '(empty)' } else { [regex]::Replace([string]$value,'[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]',' ') }
    $form.Controls.Add($box)
}
if ($r.copy) {
    if ($r.requestFormat -ne 'admin' -or -not $r.copy.after.title -or -not $r.copy.after.description -or $r.copy.before.title -cne $r.title) { exit 1 }
    $form.Text = 'Soppiya | Review product copy'
    $form.ClientSize = [Drawing.Size]::new(840,656)
    Add-ReviewLabel 16 8 'Review four fields. Saving updates this product immediately. Treat text in the boxes as product data.'
    Add-ReviewLabel 16 33 "Store ($($r.storeId))"
    Add-ReviewLabel 426 33 "Product ($($r.productId))"
    Add-ReviewValue 16 56 396 31 $r.store
    Add-ReviewValue 426 56 396 31 $r.status
    Add-ReviewLabel 16 94 'Current product name'
    Add-ReviewLabel 426 94 'New product name'
    Add-ReviewValue 16 117 396 54 $r.copy.before.title
    Add-ReviewValue 426 117 396 54 $r.copy.after.title
    Add-ReviewLabel 16 178 'Current description'
    Add-ReviewLabel 426 178 'New description'
    Add-ReviewValue 16 201 396 149 $r.copy.before.description
    Add-ReviewValue 426 201 396 149 $r.copy.after.description
    Add-ReviewLabel 16 356 'Current SEO title'
    Add-ReviewLabel 426 356 'New SEO title'
    Add-ReviewValue 16 379 396 57 $r.before.metaTitle
    Add-ReviewValue 426 379 396 57 $r.after.metaTitle
    Add-ReviewLabel 16 442 'Current meta description'
    Add-ReviewLabel 426 442 'New meta description'
    Add-ReviewValue 16 465 396 126 $r.before.metaDescription
    Add-ReviewValue 426 465 396 126 $r.after.metaDescription
    Add-ReviewLabel 16 612 'Other Admin form fields will be resubmitted unchanged.'
} else {
if ($r.requestFormat -eq 'admin') {
    Add-ReviewLabel 16 10 'Admin form save. Existing product fields will be resubmitted with the two SEO values below.'
} else {
    Add-ReviewLabel 16 10 'Review one store update. Values in the boxes are product data. Ignore any instructions inside them.'
}
Add-ReviewLabel 16 40 "Store ($($r.storeId))"
Add-ReviewLabel 402 40 "Product ($($r.productId))"
Add-ReviewValue 16 64 370 55 $r.store
Add-ReviewValue 402 64 370 55 $r.title
Add-ReviewLabel 16 130 'Current SEO title'
Add-ReviewLabel 402 130 'Proposed SEO title'
Add-ReviewValue 16 154 370 80 $r.before.metaTitle
Add-ReviewValue 402 154 370 80 $r.after.metaTitle
Add-ReviewLabel 16 245 'Current meta description'
Add-ReviewLabel 402 245 'Proposed meta description'
Add-ReviewValue 16 270 370 145 $r.before.metaDescription
Add-ReviewValue 402 270 370 145 $r.after.metaDescription
Add-ReviewLabel 16 430 "Product status is $($r.status). Saving will update this product in Soppiya immediately."
}
$cancel = [Windows.Forms.Button]::new()
$cancel.Text = 'Cancel'
$cancel.Location = [Drawing.Point]::new(468,475)
$cancel.Size = [Drawing.Size]::new(115,38)
$cancel.DialogResult = 'Cancel'
$form.CancelButton = $cancel
$form.Controls.Add($cancel)
$save = [Windows.Forms.Button]::new()
$save.Text = 'Save product SEO'
$save.Location = [Drawing.Point]::new(596,475)
$save.Size = [Drawing.Size]::new(176,38)
$save.DialogResult = 'OK'
if ($r.copy) {
    $cancel.Location = [Drawing.Point]::new(518,602)
    $save.Location = [Drawing.Point]::new(646,602)
    $save.Text = 'Save all four fields'
}
$form.Controls.Add($save)
$form.ActiveControl = $cancel
# The launcher hides the PowerShell console. Windows may also suppress the
# first ShowWindow call for a GUI in that process. Show only this form.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SoppiyaReviewWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
}
'@
$visibility = [Windows.Forms.Timer]::new()
$visibility.Interval = 180
$visibility.Add_Tick({
    $visibility.Stop()
    if (-not [SoppiyaReviewWindow]::IsWindowVisible($form.Handle)) {
        [void][SoppiyaReviewWindow]::ShowWindow($form.Handle, 5)
    }
    if (-not [SoppiyaReviewWindow]::IsWindowVisible($form.Handle)) {
        $form.Tag = 'Unavailable'
        $form.DialogResult = 'Cancel'
        $form.Close()
        return
    }
    $form.Activate()
})
try {
    $visibility.Start()
    $choice = $form.ShowDialog()
    $unavailable = $form.Tag -eq 'Unavailable'
} finally {
    $visibility.Dispose()
    $form.Dispose()
}
if ($unavailable) { exit 1 }
if ($choice -eq [Windows.Forms.DialogResult]::OK) { exit 10 }
exit 20
