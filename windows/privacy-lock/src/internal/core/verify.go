package core

// 登录验密的结果分类（找回链一，WORKORDER §5）。
// 只有「服务器明确拒绝」才计入失败计数；网络不可达单独成类、不计数。
type VerifyKind int

const (
	VerifyOK VerifyKind = iota
	VerifyBadCredentials
	VerifyUnreachable
)

// LoginVerifier 抽象「用 QFRemote 登录密码向服务器验密」。
// 生产实现在 internal/httpsverify（HTTPS 核验面）；
// 测试用替身实现。返回验真后的账号名（服务器口径），供机主核对。
type LoginVerifier interface {
	VerifyLogin(username, password string) (VerifyKind, string)
}
