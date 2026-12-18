# alienware-control

Extensão do GNOME Shell para o **Alienware 16 Aurora (AC16250)** no Arch
Linux (GNOME 48–51, Wayland): um indicador no painel, à direita, que troca
o perfil térmico e mostra temperaturas, uso de CPU/GPU/memória e rotação das
ventoinhas. Inspirada em
[alienware-fan-control-linux](https://github.com/Zeta1209/alienware-fan-control-linux)
(MIT), mas sem lm-sensors nem fancontrol: tudo passa pelo driver
`alienware-wmi` do kernel, que já expõe os perfis do firmware (AWCC).

![Menu da extensão no painel do GNOME Shell](docs/screenshot.png)

## Hardware usado

| Fonte | O que dá | Observação |
|---|---|---|
| `/sys/firmware/acpi/platform_profile` (alienware-wmi) | perfil térmico do firmware: `cool quiet balanced balanced-performance performance custom` | escrita como root |
| hwmon `alienware_wmi` | temperatura CPU/GPU do EC, RPM das 2 ventoinhas, `fanN_boost` (0–255) | `fanN_boost` escrita como root |
| hwmon `coretemp` | temperatura do pacote e de cada núcleo | temperatura principal do painel |
| hwmon `dell_ddv` | temperatura da memória | |
| hwmon `nvme` | temperatura do SSD | |
| `/proc/stat`, `/proc/meminfo`, `cpufreq` | uso e frequência da CPU, memória | |
| `gt_act_freq_mhz` (i915) | frequência da iGPU Intel como medida de carga | |
| `power/runtime_status` da RTX 3050 | dGPU ativa ou suspensa | o driver é o nouveau, sem `nvidia-smi`; os sensores da dGPU não são lidos para não acordá-la |

O hwmon `dell_smm` (PWM de 3 níveis) **não** é usado: as chamadas SMM podem
travar a máquina por instantes e brigam com o controle do firmware.

## Perfis

| Perfil | platform_profile | fan boost | Efeito |
|---|---|---|---|
| **Quiet** | `quiet` | 0 | limites de potência baixos, curva de ventoinha silenciosa do firmware |
| **Balanced** | `balanced` | 0 | padrão do firmware; é também o estado seguro |
| **Performance** | `performance` | 0 | limites de potência altos (e G-Mode, se o modelo tiver), curva do firmware |
| **Full speed** | `performance` | 255 | ventoinhas no máximo: o driver aplica `pwm = base + boost/255 × (max − base)` |

Medido na máquina (ociosa, 15 s após a troca): Quiet ~3100 RPM, Balanced
~3100–3900, Performance ~3300–3600 e Full speed ~6200/5850 RPM (CPU/GPU,
perto do `fan_max` de 6000). O boost funciona sem o perfil `custom`.

As ventoinhas continuam sempre sob controle do firmware: o boost só soma
rotação em cima da curva automática, nunca a reduz. O helper grava o boost
explicitamente em todo perfil (0 fora do Full speed) e, se qualquer escrita
falhar, volta para `balanced` com boost 0. Perfis trocados por fora
(`cool`, `custom`, `balanced-performance`) aparecem no menu como "fora da
lista".

## Instalação

```sh
make install              # extensão do usuário (sem root), já habilitada
sudo make install-helper  # helper root + política polkit (uma vez)
```

- `install-helper` coloca `helper/alienware-profile` em
  `/usr/local/libexec/alienware-profile` e a política
  `io.github.ciceroverneck.alienware-control.policy` em
  `/usr/share/polkit-1/actions/`. A política libera (`allow_active=yes`) só
  esse executável para a sessão local ativa: a extensão chama
  `pkexec /usr/local/libexec/alienware-profile set <perfil>` sem pedir senha.
  O helper só aceita os quatro nomes da tabela acima.
- No Wayland o Shell só descobre uma extensão nova no login: depois do
  primeiro `make install`, saia e entre de novo na sessão. Atualizações
  seguintes também só carregam após novo login.

Nenhum pacote extra é necessário (só `polkit`, já presente no GNOME).

## Uso

Clique no ícone (o ícone mostra o perfil atual e, ao lado, a temperatura do
pacote da CPU com cor por faixa: verde < 60 °C, amarelo < 75 °C, laranja
< 90 °C, vermelho acima). O menu tem os quatro perfis e as seções
Temperaturas, Uso e Ventoinhas.

A leitura é leve: sem processos externos, só arquivos de sysfs/procfs lidos
de forma assíncrona. Com o menu fechado lê 4 arquivos a cada 5 s; com o
menu aberto, todos os sensores a cada 2 s.

Pela linha de comando:

```sh
/usr/local/libexec/alienware-profile get
pkexec /usr/local/libexec/alienware-profile set full-speed
```

## Desinstalação

```sh
make uninstall              # desabilita e remove a extensão
sudo make uninstall-helper  # volta para balanced e remove helper e política
```

## Desenvolvimento

```sh
make test   # sintaxe, testes do helper num sysfs falso e uma leitura real dos sensores
```

Logs da extensão: `journalctl --user -b | grep -i alienware`.
