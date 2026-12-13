{{- define "dealflow.name" -}}
{{- printf "%s-%s" .root.Release.Name .component -}}
{{- end -}}

{{- define "dealflow.selector" -}}
app.kubernetes.io/instance: {{ .root.Release.Name | quote }}
app.kubernetes.io/component: {{ .component | quote }}
{{- end -}}

{{- define "dealflow.labels" -}}
app.kubernetes.io/name: dealflow
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
app.kubernetes.io/version: {{ .root.Values.release.version | quote }}
{{ include "dealflow.selector" . }}
{{- end -}}

{{- define "dealflow.annotations" -}}
dealflow.io/source-revision: {{ .Values.release.commit | quote }}
dealflow.io/release-run: {{ .Values.release.run_id | quote }}
{{- end -}}

{{- define "dealflow.security" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: ["ALL"]
{{- end -}}

{{- define "dealflow.podSecurity" -}}
runAsNonRoot: true
runAsUser: {{ .uid }}
runAsGroup: {{ .gid }}
fsGroup: {{ .gid }}
fsGroupChangePolicy: OnRootMismatch
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "dealflow.pullSecret" -}}
{{- with .Values.imagePullSecret }}
imagePullSecrets:
  - name: {{ . | quote }}
{{- end }}
{{- end -}}

{{- define "dealflow.secretKey" -}}
- name: {{ .key }}
  valueFrom:
    secretKeyRef:
      name: {{ .root.Values.secretName | quote }}
      key: {{ .key }}
{{- end -}}

{{- define "dealflow.appEnv" -}}
envFrom:
  - configMapRef:
      name: {{ .Release.Name }}-config
env:
  {{- range $key := list "DATABASE_URL" "JWT_SECRET" "ARCJET_KEY" }}
  {{- include "dealflow.secretKey" (dict "root" $ "key" $key) | nindent 2 }}
  {{- end }}
  {{- if .Values.config.adminMfa }}
  {{- include "dealflow.secretKey" (dict "root" $ "key" "ADMIN_MFA_ENCRYPTION_KEY") | nindent 2 }}
  {{- end }}
  {{- if eq .Values.config.documentStorage "r2" }}
  {{- range $key := list "R2_ACCOUNT_ID" "R2_ACCESS_KEY_ID" "R2_SECRET_ACCESS_KEY" }}
  {{- include "dealflow.secretKey" (dict "root" $ "key" $key) | nindent 2 }}
  {{- end }}
  {{- end }}
  {{- if eq .Values.config.emailProvider "resend" }}
  {{- include "dealflow.secretKey" (dict "root" $ "key" "RESEND_API_KEY") | nindent 2 }}
  {{- end }}
{{- end -}}

{{- define "dealflow.validate" -}}
{{- $v := .Values -}}
{{- if not (has $v.environment (list "local" "staging" "production")) -}}
  {{- fail "environment must be local, staging or production" -}}
{{- end -}}
{{- if not (regexMatch "^[a-z][a-z0-9-]{0,40}$" .Release.Name) -}}
  {{- fail "Use a simple Helm release name of at most 41 characters" -}}
{{- end -}}
{{- if and $v.externalSecrets.enabled (or (empty $v.externalSecrets.storeName) (empty $v.externalSecrets.remoteKey)) -}}
  {{- fail "External Secrets requires an existing namespace SecretStore and remote key" -}}
{{- end -}}
{{- if hasKey $v.scheduling.nodeLabels "kubernetes.io/os" -}}
  {{- fail "Use the chart OS constraint" -}}
{{- end -}}
{{- $release := $v.release -}}
{{- if or (ne ($release.schema | int) 1) (not (regexMatch "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$" ($release.version | default ""))) (not (regexMatch "^[a-f0-9]{40}$" ($release.commit | default ""))) (not (regexMatch "^[1-9][0-9]{0,19}$" ($release.run_id | default ""))) -}}
  {{- fail "Supply the approved release record using the deployment verifier" -}}
{{- end -}}
{{- range $role := list "backend" "frontend" "clamav" -}}
  {{- $ref := index ($release.images | default dict) $role | default "" -}}
  {{- if not (regexMatch (printf "^ghcr\\.io/sadmanuddin/dealflow-%s@sha256:[a-f0-9]{64}$" $role) $ref) -}}
    {{- fail (printf "Expected a role-specific immutable GHCR digest for %s" $role) -}}
  {{- end -}}
{{- end -}}
{{- if not $v.secretName -}}
  {{- fail "secretName must name an existing runtime Secret" -}}
{{- end -}}
{{- if not $v.imagePullSecret -}}
  {{- fail "imagePullSecret must name an existing GHCR pull Secret" -}}
{{- end -}}
{{- if and $v.scanner.updates (not $v.network.scannerPublicHTTPS) -}}
  {{- fail "Scanner updates require scanner HTTPS egress" -}}
{{- end -}}
{{- if and (eq $v.config.documentStorage "r2") (not $v.config.r2Bucket) -}}
  {{- fail "R2 storage requires config.r2Bucket" -}}
{{- end -}}
{{- range $v.config.trustedProxyCidrs -}}
  {{- if or (not (regexMatch "^[0-9A-Fa-f:.]+/[0-9]{1,3}$" .)) (regexMatch "/0+$" .) -}}
    {{- fail "Trusted proxies must be scoped CIDRs" -}}
  {{- end -}}
{{- end -}}
{{- if and $v.ingress.enabled (or (not $v.ingress.host) (not $v.ingress.className) (not $v.ingress.controllerNamespace) (not $v.ingress.controllerInstance) (empty $v.config.trustedProxyCidrs)) -}}
  {{- fail "Ingress requires host, class, controller selectors and trusted proxy CIDRs" -}}
{{- end -}}
{{- if $v.fixture.enabled -}}
  {{- if or (ne $v.environment "local") (ne .Release.Namespace "dealflow-test") $v.network.apiPublicHTTPS $v.network.workerPublicHTTPS (ne $v.network.scannerPublicHTTPS $v.scanner.updates) (ne $v.config.emailProvider "mock") (and (eq $v.config.documentStorage "r2") (or (ne $v.config.r2Endpoint "http://dealflow-fixture:8081") (ne $v.config.r2Bucket "dealflow_isolated"))) -}}
    {{- fail "Fixtures require the isolated local namespace and must use fixture endpoints" -}}
  {{- end -}}
{{- end -}}
{{- if $v.scanner.emulatedImage -}}
  {{- if or (not $v.fixture.enabled) (not (regexMatch "^ghcr\\.io/sadmanuddin/dealflow-clamav@sha256:[a-f0-9]{64}$" $v.scanner.emulatedImage)) -}}
    {{- fail "An emulated scanner requires the signed index's AMD64 child and the isolated fixture environment" -}}
  {{- end -}}
{{- end -}}
{{- if ne $v.environment "local" -}}
  {{- if or (not $v.ingress.enabled) (not $v.ingress.tlsSecret) (ne $v.config.origin (printf "https://%s" $v.ingress.host)) (not $v.scanner.enabled) (not $v.scanner.updates) (not $v.scanner.storageClass) (not $v.network.apiPublicHTTPS) (not $v.network.workerPublicHTTPS) -}}
    {{- fail "Staging and production require matching HTTPS origin and ingress host, TLS, a persistent updated scanner and app HTTPS egress" -}}
  {{- end -}}
  {{- if or (not $v.config.adminMfa) (ne $v.config.documentStorage "r2") (ne $v.config.emailProvider "resend") (not $v.config.emailFrom) (not (regexMatch "^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$" $v.config.r2Bucket)) (and $v.config.r2Endpoint (not (hasPrefix "https://" $v.config.r2Endpoint))) -}}
    {{- fail "Staging and production require administrator MFA, HTTPS R2 and a Resend sender" -}}
  {{- end -}}
{{- end -}}
{{- if and $v.backend.hpa.enabled (or (lt (int $v.backend.hpa.min) 1) (lt (int $v.backend.hpa.max) (int $v.backend.hpa.min))) -}}
  {{- fail "Backend HPA replica bounds are invalid" -}}
{{- end -}}
{{- if and (eq $v.environment "production") (or (lt (int $v.frontend.replicas) 2) (lt (int $v.backend.replicas) 2) (and $v.backend.hpa.enabled (lt (int $v.backend.hpa.min) 2)) (not $v.frontend.pdb) (not $v.backend.pdb)) -}}
  {{- fail "Production requires two web and API replicas and disruption budgets" -}}
{{- end -}}
{{- end -}}
