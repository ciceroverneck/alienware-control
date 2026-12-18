UUID := alienware-control@ciceroverneck
PREFIX ?= /usr/local
HELPER_DIR := $(PREFIX)/libexec
POLICY_DIR ?= /usr/share/polkit-1/actions
POLICY := io.github.ciceroverneck.alienware-control.policy

.PHONY: help install uninstall install-helper uninstall-helper test

help:
	@echo "make install            install and enable the GNOME extension (current user)"
	@echo "sudo make install-helper install the root helper and its polkit policy"
	@echo "make uninstall          remove the GNOME extension"
	@echo "sudo make uninstall-helper restore balanced and remove the helper"
	@echo "make test               syntax checks, helper tests and a sensor reading"

install:
	scripts/install-extension.sh

uninstall:
	scripts/uninstall-extension.sh

install-helper:
	install -D -m 0755 -o root -g root helper/alienware-profile $(DESTDIR)$(HELPER_DIR)/alienware-profile
	install -D -m 0644 -o root -g root helper/$(POLICY) $(DESTDIR)$(POLICY_DIR)/$(POLICY)

# Leaves the machine in the safe state (balanced, automatic fans) before
# removing the helper.
uninstall-helper:
	-$(HELPER_DIR)/alienware-profile set balanced
	rm -f $(DESTDIR)$(HELPER_DIR)/alienware-profile $(DESTDIR)$(POLICY_DIR)/$(POLICY)

test:
	bash -n helper/alienware-profile scripts/*.sh
	xmllint --noout helper/$(POLICY)
	tests/helper-test.sh
	gjs -m tests/sensors-smoke.js >/dev/null
	@echo "all tests passed"
