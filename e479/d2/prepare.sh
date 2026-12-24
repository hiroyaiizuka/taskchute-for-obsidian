#!/bin/bash
# Home folders with one prompt theme each, every theme at a fixed version. GitHub Actions only.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
root="$1"
mkdir -p "$root/themes" "$root/homes" "$root/bin"

take() { # folder, repository, commit
  mkdir -p "$root/themes/$1"
  git -C "$root/themes/$1" init -q
  git -C "$root/themes/$1" fetch -q --depth 1 "https://github.com/$2" "$3"
  git -C "$root/themes/$1" checkout -q FETCH_HEAD
  test "$(git -C "$root/themes/$1" rev-parse HEAD)" = "$3"
}
take p10k-1.21.0 romkatv/powerlevel10k 50a35cc8d9f1488d18fb8aea6cddcfc31189cc9f
take p10k-1.20.0 romkatv/powerlevel10k 35833ea15f14b71dbcebc7e54c104d8d56ca5268
take ohmyzsh ohmyzsh/ohmyzsh 85eb471f60886ff4344dc7ede65b247640ccb287
take pure sindresorhus/pure d88d3653f578f8223b6ab28ce23b90440af87a88

case "$(uname -s)" in
  Darwin) file=starship-x86_64-apple-darwin sum=d889ede64e6adfc030c3c096ba876f36ac2f9ccbf65e77a97541720ebb300f7e ;;
  *) file=starship-x86_64-unknown-linux-gnu sum=8bff47a7f67f38cd540eb2de91e7a9664b23653de6721484e248e86aa948a0b0 ;;
esac
curl -fsSL --retry 3 -o "$root/starship.tar.gz" "https://github.com/starship/starship/releases/download/v1.28.1/$file.tar.gz"
echo "$sum  $root/starship.tar.gz" | shasum -a 256 -c -
tar -xzf "$root/starship.tar.gz" -C "$root/bin" starship

home() { mkdir -p "$root/homes/$1"; echo "$root/homes/$1"; }
h=$(home zsh-plain); echo "PS1='%~ %# '" > "$h/.zshrc"
h=$(home bash-plain); echo "PS1='\w \$ '" > "$h/.bash_profile"
h=$(home fish-plain); mkdir -p "$h/.config/fish"; echo "set -g fish_greeting" > "$h/.config/fish/config.fish"

for version in 1.21.0 1.20.0; do
  h=$(home "zsh-p10k-$version")
  cp "$root/themes/p10k-$version/config/p10k-lean.zsh" "$h/.p10k.zsh"
  printf 'source "%s/powerlevel10k.zsh-theme"\nsource ~/.p10k.zsh\n' "$root/themes/p10k-$version" > "$h/.zshrc"
  # The daemon it would fetch at the first prompt, checked by its own installer.
  HOME="$h" XDG_CACHE_HOME="$h/.cache" sh "$root/themes/p10k-$version/gitstatus/install" -f
done

# As `p10k configure` writes it, the quick first prompt included.
h=$(home zsh-p10k-instant)
cp "$root/homes/zsh-p10k-1.21.0/.p10k.zsh" "$h/.p10k.zsh"
mkdir -p "$h/.cache"
cp -R "$root/homes/zsh-p10k-1.21.0/.cache/gitstatus" "$h/.cache/gitstatus"
{
  echo 'if [[ -r "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh" ]]; then'
  echo '  source "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh"'
  echo 'fi'
  printf 'source "%s/powerlevel10k.zsh-theme"\nsource ~/.p10k.zsh\n' "$root/themes/p10k-1.21.0"
} > "$h/.zshrc"

h=$(home zsh-ohmyzsh)
printf 'export ZSH="%s"\nZSH_THEME=robbyrussell\nplugins=(git)\nzstyle ":omz:update" mode disabled\nsource $ZSH/oh-my-zsh.sh\n' "$root/themes/ohmyzsh" > "$h/.zshrc"
h=$(home zsh-pure)
printf 'fpath+=("%s")\nautoload -U promptinit; promptinit\nprompt pure\n' "$root/themes/pure" > "$h/.zshrc"
h=$(home zsh-starship); echo "eval \"\$('$root/bin/starship' init zsh)\"" > "$h/.zshrc"
h=$(home bash-starship); echo "eval \"\$('$root/bin/starship' init bash)\"" > "$h/.bash_profile"
h=$(home fish-starship); mkdir -p "$h/.config/fish"
printf "set -g fish_greeting\n'%s' init fish | source\n" "$root/bin/starship" > "$h/.config/fish/config.fish"

# Ubuntu's own zshrc asks about folders of the runner before any ~/.zshrc is read; the shell would wait there.
for h in "$root"/homes/zsh-*; do echo 'skip_global_compinit=1' > "$h/.zshenv"; done
echo 'ZSH_DISABLE_COMPFIX=true' >> "$root/homes/zsh-ohmyzsh/.zshenv"

mkdir -p "$root/repo"
git -C "$root/repo" init -q
git -C "$root/repo" -c user.name=probe -c user.email=probe@example.invalid commit -q --allow-empty -m start
ls "$root/homes"
