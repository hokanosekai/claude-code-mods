# Reproducible builds: same source + same Go version = same bytes.
VERSION ?= dev
export GOTOOLCHAIN = local
GO_FLAGS = -trimpath -buildvcs=false
LD_FLAGS = -s -w -buildid= -X main.version=$(VERSION)
TARGETS = linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64

.PHONY: dist test clean

test:
	go test ./...
	go vet ./...

dist: clean
	@mkdir -p dist
	@for t in $(TARGETS); do \
		os=$${t%/*}; arch=$${t#*/}; ext=; [ "$$os" = windows ] && ext=.exe; \
		CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch go build $(GO_FLAGS) -ldflags "$(LD_FLAGS)" \
			-o dist/bambu-helper_$${os}_$${arch}$$ext ./cmd/bambu-helper || exit 1; \
	done
	cd dist && sha256sum bambu-helper_* > checksums.txt

clean:
	rm -rf dist
