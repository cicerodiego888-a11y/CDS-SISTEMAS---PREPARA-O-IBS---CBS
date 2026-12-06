$term = 'C:\Users\cicer\.cursor\projects\c-projetos-CDS-SISTEMAS-PREPARA-O-IBS-CBS\terminals\38653.txt'
$lines = Get-Content $term
Write-Output ("totalLines=" + $lines.Count)
$hits = $lines | Select-String -Pattern 'bloqueado|PERSISTENCIA_FALHOU|UNKNOWN|TX_FINALIZE|finaliza|inconclusivo|Resultado|pinpad_ack|TX_CONTINUE|TX_START|DISPLAY|COLETA|continuidade'
foreach ($h in $hits) {
  $line = $h.Line
  if ($line.Length -gt 380) { $line = $line.Substring(0, 380) }
  Write-Output ("L" + $h.LineNumber + ": " + $line)
}
