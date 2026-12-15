import unittest
from datetime import datetime
from eurusd import initial, step, advance, exit_price, LONDON, BAR


class TestPaper(unittest.TestCase):
    def setUp(self):
        self.start=int(datetime(2026,7,6,0,tzinfo=LONDON).timestamp())
        self.t=self.start+96*BAR
        self.s=initial(self.t-45)
        self.eur={i:(1.09,1.1,1.08,1.09) for i in range(self.start,self.t,BAR)}
        self.aud={i:(.65,)*4 for i in range(self.start,self.t+240*BAR,BAR)}
        advance(self.s,self.eur,self.aud,self.t)

    def add(self,*prices):
        for p in prices:
            self.eur[self.t]=p
            self.t+=BAR
        advance(self.s,self.eur,self.aud,self.t)

    def test_long(self):
        self.add((1.09,1.102,1.09,1.101),(1.101,1.103,1.099,1.102))
        p=self.s["position"]
        self.assertEqual(p["stop"],1.0989)
        self.assertEqual(p["target"],1.1082)
        self.assertLessEqual(p['risk'],5)
        self.assertLessEqual(p['units']*p['entry']/.65,980)
        self.add((1.102,1.11,1.10,1.11))
        self.assertGreater(self.s['balance'],1000)
        self.add()
        self.assertEqual(len(self.s['trades']),1)
        self.assertEqual(self.s['trades'][0]['reason'],'Target')
        self.assertEqual(exit_price(p,1.101,1.12,1.095,1.10,False),(1.0989,'Stop'))
        self.assertEqual(exit_price(p,1.094,1.11,1.093,1.10,False),(1.094,'Stop'))

    def test_short_session(self):
        self.add((1.09,1.092,1.077,1.079),(1.079,1.081,1.077,1.078))
        self.assertEqual(self.s['position']['side'],-1)
        step(self.s,self.start+191*BAR,(1.078,1.079,1.076,1.077),.65)
        self.assertEqual(self.s['trades'][0]['reason'],'Session close')
        self.assertIsNone(self.s['position'])

    def test_failed_retest(self):
        self.add((1.09,1.102,1.09,1.101),(1.101,1.103,1.099,1.099))
        self.assertIsNone(self.s['pending'])
        self.assertIsNone(self.s['position'])

    def test_expired(self):
        self.add((1.09,1.102,1.09,1.101),*[(1.101,1.103,1.101,1.102)]*6)
        self.assertIsNone(self.s['pending'])

    def test_no_retroactive_entries(self):
        self.s['start']=self.t+600
        self.add((1.09,1.102,1.09,1.101),(1.101,1.103,1.099,1.102))
        self.assertIsNone(self.s['position'])
        self.assertIsNone(self.s['pending'])

    def test_gaps(self):
        with self.assertRaises(ValueError):
            advance(self.s,self.eur,self.aud,self.t+3600)
        self.t+=BAR
        with self.assertRaises(ValueError):
            self.add((1.09,)*4)

    def test_third_and_thirtieth_allowed(self):
        for count in (2,29):
            self.setUp()
            self.s['entries']=count
            self.add((1.09,1.102,1.09,1.101),(1.101,1.103,1.099,1.102))
            self.assertEqual(self.s['entries'],count+1)
            self.assertIsNotNone(self.s['position'])

    def test_no_forced_trade(self):
        self.add(*[(1.09,1.099,1.081,1.09)]*36)
        self.assertEqual(self.s['entries'],0)
        self.assertIsNone(self.s['position'])

    def test_limit(self):
        self.s['entries']=30
        self.add((1.09,1.102,1.09,1.101),(1.101,1.103,1.099,1.102))
        self.assertIsNone(self.s['position'])

if __name__=='__main__':
    unittest.main()
