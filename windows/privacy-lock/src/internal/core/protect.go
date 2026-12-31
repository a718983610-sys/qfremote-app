package core

// Protector 抽象「状态数据的机器级保护」。
// 生产（Windows）：DPAPI LocalMachine，见 protect_windows.go。
// 非 Windows：仅供实验室自测的 AES-GCM 文件密钥实现，见 protect_other.go，
// 严禁作为生产口径——它的存在只是让状态机逻辑能在 Linux 上全量测试。
type Protector interface {
	Protect(plain []byte) ([]byte, error)
	Unprotect(cipher []byte) ([]byte, error)
}
