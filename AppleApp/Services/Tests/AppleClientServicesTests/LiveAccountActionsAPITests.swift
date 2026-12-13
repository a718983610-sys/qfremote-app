import XCTest
@testable import AppleClientServices

final class LiveAccountActionsAPITests: XCTestCase {

    // MARK: 注册校验（网页 Views.register 同口径）

    func testValidateRegistration() {
        XCTAssertNil(LiveAccountActionsAPI.validateRegistration(
            username: "abc12345", password: "password1", password2: "password1", agreed: true))
        // 账号：须 8–32 位字母+数字组合
        for bad in ["abc1234", "abcdefgh", "12345678", "abc1234!", String(repeating: "a1", count: 17)] {
            XCTAssertEqual(LiveAccountActionsAPI.validateRegistration(
                username: bad, password: "password1", password2: "password1", agreed: true),
                "账号需为 8 至 32 位字母与数字组合。", bad)
        }
        XCTAssertEqual(LiveAccountActionsAPI.validateRegistration(
            username: "abc12345", password: "short12", password2: "short12", agreed: true),
            "密码须为 8 至 64 位。")
        XCTAssertEqual(LiveAccountActionsAPI.validateRegistration(
            username: "abc12345", password: String(repeating: "x", count: 65),
            password2: String(repeating: "x", count: 65), agreed: true),
            "密码须为 8 至 64 位。")
        XCTAssertEqual(LiveAccountActionsAPI.validateRegistration(
            username: "abc12345", password: "password1", password2: "password2", agreed: true),
            "两次输入的密码不一致。")
        XCTAssertEqual(LiveAccountActionsAPI.validateRegistration(
            username: "abc12345", password: "password1", password2: "password1", agreed: false),
            "请先阅读并同意《用户协议》与《隐私说明》。")
    }

    func testMapRegisterOutcomes() {
        XCTAssertEqual(LiveAccountActionsAPI.mapRegister(
            data: Data(#"{"ok":true,"trialActivated":true}"#.utf8)), .trialActivated)
        XCTAssertEqual(LiveAccountActionsAPI.mapRegister(
            data: Data(#"{"ok":true,"trialActivated":false,"accountCreated":true}"#.utf8)),
            .createdUnconfirmed)
        XCTAssertEqual(LiveAccountActionsAPI.mapRegister(
            data: Data(#"{"ok":false,"accountCreated":true}"#.utf8)), .createdUnconfirmed)
        XCTAssertEqual(LiveAccountActionsAPI.mapRegister(
            data: Data(#"{"ok":false,"msg":"该账号已被注册。"}"#.utf8)), .rejected("该账号已被注册。"))
        XCTAssertEqual(LiveAccountActionsAPI.mapRegister(data: Data("not json".utf8)), .unknown)
        XCTAssertEqual(LiveAccountActionsAPI.mapRegister(data: Data(#"{"ok":false}"#.utf8)), .unknown)
        XCTAssertTrue(RegisterOutcome.trialActivated.blocksRetry)
        XCTAssertTrue(RegisterOutcome.createdUnconfirmed.blocksRetry)
        XCTAssertFalse(RegisterOutcome.unknown.blocksRetry)
        XCTAssertTrue(RegisterOutcome.unknown.message.contains("不要重复注册"))
    }

    // MARK: 套餐表

    func testPlanCatalog() {
        XCTAssertEqual(PayPlan.catalog.map(\.id),
                       ["d1", "d7", "d30", "permanent", "pro1", "pro7", "pro30"])
        XCTAssertEqual(PayPlan.catalog.map(\.priceText),
                       ["2", "6", "9.9", "18", "2", "6", "18"])
        XCTAssertNil(PayPlan.plan(id: "proPermanent"))
        XCTAssertEqual(PayMethod.normalized("alipay"), .alipay)
        XCTAssertEqual(PayMethod.normalized("bitcoin"), .wechat)
        XCTAssertEqual(PayMethod.normalized(nil), .wechat)
    }

    // MARK: 订单/pay 映射（orders-core view/payViewData 字段）

    func testMapCreateOrderWithPay() throws {
        let json = """
        {"ok":true,"reused":false,
         "order":{"id":"pay_abc","plan":"d30","planName":"30 日套餐","amount":9.9,
                  "method":"alipay","status":"pending_pay","statusText":"待支付",
                  "remainingSec":840,"canContinue":true,"canSubmit":true,"orderNo":null,"keyStr":null},
         "pay":{"orderId":"pay_abc","plan":"d30","planName":"30 日套餐","amount":9.9,
                "method":"alipay","cardUrl":"/license/pay-cards/pay-alipay-9.9.png",
                "otherCardUrl":"/license/pay-cards/pay-wechat-9.9.png",
                "remainingSec":840,"status":"pending_pay"}}
        """
        let created = try LiveAccountActionsAPI.mapCreateOrder(data: Data(json.utf8), statusCode: 200)
        XCTAssertFalse(created.reused)
        XCTAssertEqual(created.order.id, "pay_abc")
        XCTAssertEqual(created.order.amountText, "9.9")
        XCTAssertEqual(created.order.method, .alipay)
        XCTAssertTrue(created.order.isPendingPay)
        XCTAssertNil(created.order.keyString)
        XCTAssertEqual(created.pay?.cardPath, "/license/pay-cards/pay-alipay-9.9.png")
        XCTAssertEqual(created.pay?.otherCardPath, "/license/pay-cards/pay-wechat-9.9.png")
        XCTAssertEqual(created.pay?.remainingSec, 840)
    }

    func testMapCreateOrderFailures() {
        XCTAssertThrowsError(try LiveAccountActionsAPI.mapCreateOrder(
            data: Data(#"{"ok":false,"msg":"套餐不正确。"}"#.utf8), statusCode: 200)) {
            XCTAssertEqual($0 as? AccountActionError, .server("套餐不正确。"))
        }
        XCTAssertThrowsError(try LiveAccountActionsAPI.mapCreateOrder(
            data: Data("{}".utf8), statusCode: 401)) {
            XCTAssertEqual($0 as? AccountActionError, .sessionExpired)
        }
        XCTAssertThrowsError(try LiveAccountActionsAPI.mapCreateOrder(
            data: Data("garbage".utf8), statusCode: 200)) {
            XCTAssertEqual($0 as? AccountActionError, .invalidResponse)
        }
    }

    func testMapOrderListAndStatusFallback() throws {
        let json = """
        {"ok":true,"orders":[
          {"id":"pay_1","plan":"pro7","amount":6,"method":"wechat","status":"reviewing",
           "statusText":"审核通过","canContinue":false,"canSubmit":false,"keyStr":"QF-KEY-1"},
          {"id":"pay_2","plan":"d1","amount":2,"method":"wechat","status":"expired"},
          {"id":"pay_3","plan":"d7","amount":6,"method":"wechat","status":"weird_state"},
          {"plan":"d7","status":"pending_pay"}]}
        """
        let orders = try LiveAccountActionsAPI.mapOrderList(data: Data(json.utf8), statusCode: 200)
        XCTAssertEqual(orders.count, 3) // 无 id 行丢弃，不编造
        XCTAssertEqual(orders[0].statusText, "审核通过") // 服务端文案优先
        XCTAssertEqual(orders[0].keyString, "QF-KEY-1")
        XCTAssertEqual(orders[0].planName, "Pro 7 日") // planName 缺失回落套餐表
        XCTAssertEqual(orders[1].statusText, "已过期")
        XCTAssertFalse(orders[1].canSubmit)
        XCTAssertEqual(orders[2].statusText, "状态确认中") // 未知状态不露英文码
    }

    func testMapContinueAndSubmit() throws {
        let pay = try LiveAccountActionsAPI.mapContinue(data: Data("""
        {"ok":true,"pay":{"orderId":"pay_9","plan":"permanent","amount":18,"method":"wechat",
                          "remainingSec":600,"status":"pending_pay"}}
        """.utf8), statusCode: 200)
        XCTAssertEqual(pay.amountText, "18")
        XCTAssertEqual(pay.cardPath, "/license/pay-cards/pay-wechat-18.png") // cardUrl 缺失回落

        let order = try LiveAccountActionsAPI.mapSubmit(data: Data("""
        {"ok":true,"order":{"id":"pay_9","plan":"permanent","amount":18,"method":"wechat",
                            "status":"reviewing","statusText":"正在审核","orderNo":"4200001234"}}
        """.utf8), statusCode: 200)
        XCTAssertTrue(order.isReviewing)
        XCTAssertEqual(order.orderNo, "4200001234")

        XCTAssertThrowsError(try LiveAccountActionsAPI.mapSubmit(
            data: Data(#"{"ok":false,"code":"ORDER_NO_USED","msg":"该订单号已被使用。"}"#.utf8),
            statusCode: 200)) {
            XCTAssertEqual($0 as? AccountActionError, .server("该订单号已被使用。"))
        }
    }

    func testAmountText() {
        XCTAssertEqual(LiveAccountActionsAPI.amountText(NSNumber(value: 9.9)), "9.9")
        XCTAssertEqual(LiveAccountActionsAPI.amountText(NSNumber(value: 18)), "18")
        XCTAssertEqual(LiveAccountActionsAPI.amountText("9.9"), "9.9")
        XCTAssertNil(LiveAccountActionsAPI.amountText("9.9x"))
        XCTAssertNil(LiveAccountActionsAPI.amountText(nil))
        XCTAssertNil(LiveAccountActionsAPI.amountText(NSNumber(value: -1)))
    }

    func testCardURLSameOriginOnly() {
        let api = LiveAccountActionsAPI()
        XCTAssertEqual(api.cardURL(path: "/license/pay-cards/pay-wechat-2.png")?.absoluteString,
                       "https://app.qfremote.top/license/pay-cards/pay-wechat-2.png")
        XCTAssertNil(api.cardURL(path: "//evil.example/x.png"))
        XCTAssertNil(api.cardURL(path: "https://evil.example/x.png"))
        XCTAssertNil(api.cardURL(path: "pay-wechat-2.png"))
    }

    // MARK: 提交凭证校验与未登录拦截

    func testValidateProof() {
        XCTAssertNil(LiveAccountActionsAPI.validateProof(orderNo: "420000123456", imageByteCount: 1024))
        XCTAssertEqual(LiveAccountActionsAPI.validateProof(orderNo: "  ", imageByteCount: 1024),
                       "请填写订单号。")
        XCTAssertEqual(LiveAccountActionsAPI.validateProof(orderNo: "12345", imageByteCount: 1024),
                       "请填写账单详情截图中的完整订单号。")
        XCTAssertEqual(LiveAccountActionsAPI.validateProof(orderNo: "420000123456", imageByteCount: nil),
                       "请选择账单详情截图。")
        XCTAssertEqual(LiveAccountActionsAPI.validateProof(
            orderNo: "420000123456", imageByteCount: 13 * 1024 * 1024),
            "截图文件过大，请上传不超过 12 MB 的 JPG 或 PNG 图片。")
    }

    func testGuestNeverCreatesOrder() async {
        let api = LiveAccountActionsAPI()
        do {
            _ = try await api.createOrder(cookie: nil, planID: "d30", method: .wechat)
            XCTFail("未登录不得建单")
        } catch let error as AccountActionError {
            XCTAssertEqual(error, .notSignedIn)
        } catch { XCTFail("unexpected \(error)") }
        do {
            _ = try await api.listOrders(cookie: "")
            XCTFail("未登录不得查单")
        } catch let error as AccountActionError {
            XCTAssertEqual(error, .notSignedIn)
        } catch { XCTFail("unexpected \(error)") }
        do {
            _ = try await api.createOrder(cookie: "sid=x", planID: "nope", method: .wechat)
            XCTFail("未知套餐不得建单")
        } catch let error as AccountActionError {
            XCTAssertEqual(error, .server("套餐不正确。"))
        } catch { XCTFail("unexpected \(error)") }
    }
}
