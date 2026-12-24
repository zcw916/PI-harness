$ErrorActionPreference = 'Stop'
$title = [string]$env:PI_TOAST_TITLE
$body = [string]$env:PI_TOAST_BODY
if ([string]::IsNullOrWhiteSpace($title)) { $title = 'Pi' }
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$texts = $xml.GetElementsByTagName('text')
$texts.Item(0).AppendChild($xml.CreateTextNode($title)) > $null
$texts.Item(1).AppendChild($xml.CreateTextNode($body)) > $null
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Pi').Show([Windows.UI.Notifications.ToastNotification]::new($xml))
