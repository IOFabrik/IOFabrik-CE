package services

import "sync"

// LDSDK is enabled by default. An application-license integration can override
// that default with this trusted native callback.
// There is deliberately no settings field, environment override or Wails setter.
var ldsdkLicense struct {
	sync.RWMutex
	provider func() bool
}

func SetLDSDKLicenseProvider(provider func() bool) {
	ldsdkLicense.Lock()
	defer ldsdkLicense.Unlock()
	ldsdkLicense.provider = provider
}

func licensedLDSDK() bool {
	ldsdkLicense.RLock()
	provider := ldsdkLicense.provider
	ldsdkLicense.RUnlock()
	return provider == nil || provider()
}

type LDSDKFeatures struct {
	Enabled bool `json:"enabled"`
}
type AppFeatures struct {
	LDSDK LDSDKFeatures `json:"ldsdk"`
}

func (s *SettingsService) GetFeatures() AppFeatures {
	return AppFeatures{LDSDK: LDSDKFeatures{Enabled: licensedLDSDK()}}
}
