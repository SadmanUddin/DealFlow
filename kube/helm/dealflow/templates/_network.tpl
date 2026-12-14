{{- define "dealflow.dnsRule" -}}
- to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: {{ .Values.network.dnsNamespace | quote }}
      podSelector:
        matchLabels:
          k8s-app: {{ .Values.network.dnsApp | quote }}
  ports:
    - {protocol: UDP, port: 53}
    - {protocol: TCP, port: 53}
{{- end -}}

{{- define "dealflow.publicRule" -}}
- to:
    - ipBlock:
        cidr: 0.0.0.0/0
        except:
          {{- $reserved := list "0.0.0.0/8" "10.0.0.0/8" "100.64.0.0/10" "127.0.0.0/8" "169.254.0.0/16" "172.16.0.0/12" "192.168.0.0/16" "192.0.0.0/24" "192.0.2.0/24" "192.88.99.0/24" "198.51.100.0/24" "203.0.113.0/24" "198.18.0.0/15" "224.0.0.0/4" "240.0.0.0/4" }}
          {{- toYaml (concat $reserved .root.Values.network.additionalDenyCIDRs | uniq) | nindent 10 }}
  ports:
    - {protocol: TCP, port: {{ .port }}}
{{- end -}}

{{- define "dealflow.peer" -}}
podSelector:
  matchLabels:
    {{- include "dealflow.selector" . | nindent 4 }}
{{- end -}}
