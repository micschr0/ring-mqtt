#!/bin/sh
set -eu

output=${1:?Specify the output path for the go2rtc executable}
case "$output" in /*) ;; *) output="$PWD/$output" ;; esac
script_dir=$(cd "$(dirname "$0")" && pwd)
build=$(mktemp -d)
trap 'rm -rf -- "$build"' EXIT

# Fetch the stable v1.10.0 release (e220416fd477324be6d4e85491b1b2903a8bf4ee).
export GOWORK=off GOTOOLCHAIN=local
export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org GOPRIVATE='' GONOPROXY='' GONOSUMDB=''
go mod download github.com/AlexxIT/go2rtc@v1.10.0
cp -R "$(go env GOMODCACHE)/github.com/!alexx!i!t/go2rtc@v1.10.0/." "$build"
chmod -R u+w "$build"
cd "$build"
git apply "$script_dir/go2rtc-rtsp.patch"
cp "$script_dir/go2rtc-main.go" main.go
CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -o "$output" .
cp LICENSE "$output.LICENSE"
